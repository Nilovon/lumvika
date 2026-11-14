import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { DelegatedTask, IssueFileChange, IssueGitState, IssueRepository, IssueWorkspaceState } from '@lumvika/contracts'
import { issueDir, reposDir } from '../config/paths.js'
import { childProcessEnv } from '../lib/child-env.js'
import { logger } from '../lib/logger.js'

const run = promisify(execFile)

const GIT_TIMEOUT_MS = 120_000
const CLONE_TIMEOUT_MS = 15 * 60_000
const DIFF_MAX_CHARS = 400_000
const BRANCH_PREFIX = 'lumvika/'

// What the engine keeps about an issue's workspace, next to it. `source` is the repository the
// worktree is cut from: the clone the engine made of a URL, or the user's own repository on this
// machine, which is only ever read and given a worktree, never checked out, reset or fetched into.
type WorkspaceMeta = {
    version: 1
    issueId: string
    ref: string
    kind: 'files' | 'git'
    createdAt: string
    repository: string | null
    baseBranch: string | null
    branch: string | null
    source: string | null
    // The commit the branch was cut from, what its diff is read against.
    baseCommit: string | null
    error: string | null
}

export type IssueWorkspace = { issueId: string; ref: string; kind: 'files' | 'git'; workDir: string; branch: string | null; error: string | null }

export const issueMetaPath = (issueId: string) => resolve(issueDir(issueId), 'workspace.json')
export const issueTasksPath = (issueId: string) => resolve(issueDir(issueId), 'tasks.json')
export const issueFilesDir = (issueId: string) => resolve(issueDir(issueId), 'files')
export const issueWorktreeDir = (issueId: string) => resolve(issueDir(issueId), 'repo')
export const taskWorktreeDir = (issueId: string, taskId: string) => resolve(issueDir(issueId), 'tasks', taskId)

function gitEnv(): Record<string, string> {
    return childProcessEnv({}, { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo', LC_ALL: 'C' })
}

export async function git(cwd: string, args: string[], timeout = GIT_TIMEOUT_MS): Promise<string> {
    const { stdout } = await run('git', args, { cwd, env: gitEnv(), timeout, maxBuffer: 50_000_000 })
    return stdout
}

async function gitOk(cwd: string, args: string[]): Promise<boolean> {
    try {
        await git(cwd, args)
        return true
    } catch {
        return false
    }
}

// A clone URL can carry a token (https://user:token@host/…): it never leaves the engine in a state,
// a log line or an error message.
export function maskRepository(repository: string): string {
    return repository.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]+@/i, '$1***@')
}

function gitFailure(err: unknown): string {
    const e = err as { stderr?: string; message?: string }
    const text = (e.stderr || e.message || String(err)).trim().split('\n').slice(-3).join(' ')
    return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^@/\s]+@/gi, '$1***@').slice(0, 500)
}

export function branchFor(ref: string): string {
    return `${BRANCH_PREFIX}${ref.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`
}

const isLocalPath = (repository: string) => isAbsolute(repository)
const isCloneUrl = (repository: string) => /^(https?:\/\/|ssh:\/\/|git:\/\/|git@[^:]+:)/i.test(repository)

async function readMeta(issueId: string): Promise<WorkspaceMeta | null> {
    try {
        return JSON.parse(await readFile(issueMetaPath(issueId), 'utf8')) as WorkspaceMeta
    } catch {
        return null
    }
}

async function writeJson(path: string, value: unknown): Promise<void> {
    const tmp = `${path}.tmp`
    await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    await rename(tmp, path)
}

const locks = new Map<string, Promise<unknown>>()

// One change at a time on a given folder: preparing a worktree, or a delegated task editing it.
export async function withWorkspaceLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = locks.get(key) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>(done => (release = done))
    const chained = previous.then(() => current)
    locks.set(key, chained)
    await previous.catch(() => {})
    try {
        return await fn()
    } finally {
        release()
        if (locks.get(key) === chained) locks.delete(key)
    }
}

export function isWorkspaceLocked(key: string): boolean {
    return locks.has(key)
}

// The repository a worktree is cut from. A path on this machine is used as it is, once it proves to
// be a git repository; a URL is cloned once into the engine's own folder and fetched again before a
// new branch is cut, so a branch starts from what the remote has now.
async function sourceOf(repository: string): Promise<{ source: string; remoteBase: boolean }> {
    if (isLocalPath(repository)) {
        if (!existsSync(repository)) throw new Error(`The repository ${repository} does not exist on the engine's machine.`)
        if (!(await gitOk(repository, ['rev-parse', '--git-dir']))) throw new Error(`${repository} is not a git repository.`)
        return { source: (await git(repository, ['rev-parse', '--show-toplevel'])).trim() || repository, remoteBase: false }
    }
    if (!isCloneUrl(repository)) throw new Error('The repository must be a clone URL (https://, ssh:// or git@host:path) or an absolute path on the engine machine.')
    const clone = resolve(reposDir(), createHash('sha256').update(repository).digest('hex').slice(0, 24))
    await mkdir(reposDir(), { recursive: true, mode: 0o700 })
    if (!existsSync(resolve(clone, '.git'))) {
        await rm(clone, { recursive: true, force: true })
        try {
            await run('git', ['clone', '--no-checkout', '--', repository, clone], { env: gitEnv(), timeout: CLONE_TIMEOUT_MS, maxBuffer: 10_000_000 })
        } catch (err) {
            await rm(clone, { recursive: true, force: true })
            throw new Error(`The repository could not be cloned: ${gitFailure(err)}`)
        }
    } else {
        await git(clone, ['fetch', '--prune', 'origin'], CLONE_TIMEOUT_MS).catch(err => logger.warn({ repository: maskRepository(repository), err: gitFailure(err) }, 'issue workspace: fetch failed, cutting from what the clone has'))
    }
    return { source: clone, remoteBase: true }
}

async function resolveBase(source: string, remoteBase: boolean, baseBranch: string | null): Promise<string> {
    if (baseBranch) {
        const candidates = remoteBase ? [`origin/${baseBranch}`, baseBranch] : [baseBranch, `origin/${baseBranch}`]
        for (const candidate of candidates) if (await gitOk(source, ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`])) return candidate
        throw new Error(`The branch ${baseBranch} does not exist in the repository.`)
    }
    if (remoteBase) {
        const head = (await git(source, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']).catch(() => '')).trim()
        if (head) return head
        for (const candidate of ['origin/main', 'origin/master']) if (await gitOk(source, ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`])) return candidate
        throw new Error('The repository has no default branch to start from.')
    }
    return 'HEAD'
}

async function isWorktree(path: string): Promise<boolean> {
    return existsSync(path) && (await gitOk(path, ['rev-parse', '--is-inside-work-tree']))
}

// Adds a worktree on `branch`, cut from `base` when the branch is new. `git worktree add` never
// touches the source's own working tree: changes someone has in progress there stay as they are.
// A branch already checked out elsewhere is refused by git itself, and the refusal is passed on.
async function addWorktree(source: string, path: string, branch: string, base: string): Promise<void> {
    const exists = await gitOk(source, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
    await mkdir(resolve(path, '..'), { recursive: true })
    try {
        await git(source, exists ? ['worktree', 'add', path, branch] : ['worktree', 'add', '-b', branch, path, base])
    } catch (err) {
        throw new Error(`The worktree could not be created: ${gitFailure(err)}`)
    }
}

// The issue's workspace, made on the first run and found again on every later one: the same folder,
// the same worktree and branch, whatever happened in between. A repository that cannot be prepared
// leaves the issue a plain folder and says why, so the run can report it instead of failing blind.
export async function ensureIssueWorkspace(input: { issueId: string; ref: string; repository?: IssueRepository | null }): Promise<IssueWorkspace> {
    const { issueId, ref } = input
    return withWorkspaceLock(`issue:${issueId}`, async () => {
        await mkdir(issueDir(issueId), { recursive: true, mode: 0o700 })
        const known = await readMeta(issueId)
        const repository = input.repository?.repository.trim() || known?.repository || null
        const baseBranch = input.repository?.baseBranch?.trim() || known?.baseBranch || null

        if (!repository) {
            await mkdir(issueFilesDir(issueId), { recursive: true })
            const meta: WorkspaceMeta = known && known.kind === 'files' ? known : { version: 1, issueId, ref, kind: 'files', createdAt: new Date().toISOString(), repository: null, baseBranch: null, branch: null, source: null, baseCommit: null, error: null }
            if (!known) await writeJson(issueMetaPath(issueId), meta)
            return { issueId, ref, kind: 'files', workDir: issueFilesDir(issueId), branch: null, error: null }
        }

        const worktree = issueWorktreeDir(issueId)
        const branch = known?.branch ?? branchFor(ref)
        if (known?.kind === 'git' && known.repository === repository && !known.error && (await isWorktree(worktree))) {
            return { issueId, ref, kind: 'git', workDir: worktree, branch, error: null }
        }

        const createdAt = known?.createdAt ?? new Date().toISOString()
        try {
            const { source, remoteBase } = await sourceOf(repository)
            if (!(await isWorktree(worktree))) {
                if (existsSync(worktree)) throw new Error('The folder of the worktree exists but is not a worktree; it is left as it is.')
                await git(source, ['worktree', 'prune']).catch(() => {})
                const base = await resolveBase(source, remoteBase, baseBranch)
                await addWorktree(source, worktree, branch, base)
            }
            const baseCommit = known?.baseCommit ?? ((await git(worktree, ['rev-parse', 'HEAD']).catch(() => '')).trim() || null)
            await writeJson(issueMetaPath(issueId), { version: 1, issueId, ref, kind: 'git', createdAt, repository, baseBranch, branch, source, baseCommit, error: null } satisfies WorkspaceMeta)
            return { issueId, ref, kind: 'git', workDir: worktree, branch, error: null }
        } catch (err) {
            const error = err instanceof Error ? err.message : String(err)
            logger.warn({ issue: ref, repository: maskRepository(repository), error }, 'issue workspace: repository not prepared')
            await mkdir(issueFilesDir(issueId), { recursive: true })
            await writeJson(issueMetaPath(issueId), { version: 1, issueId, ref, kind: 'git', createdAt, repository, baseBranch, branch, source: null, baseCommit: null, error } satisfies WorkspaceMeta)
            return { issueId, ref, kind: 'files', workDir: issueFilesDir(issueId), branch: null, error }
        }
    })
}

// The workspace a person opens from the issue: null when no run made one yet.
export async function issueWorkspaceRoot(issueId: string): Promise<string | null> {
    const meta = await readMeta(issueId)
    if (!meta) return null
    if (meta.kind === 'git' && !meta.error && existsSync(issueWorktreeDir(issueId))) return issueWorktreeDir(issueId)
    return existsSync(issueFilesDir(issueId)) ? issueFilesDir(issueId) : null
}

const STATUS_KINDS: Record<string, IssueFileChange['kind']> = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed', C: 'added', T: 'modified', U: 'modified' }

export function parsePorcelain(output: string): IssueFileChange[] {
    const changes: IssueFileChange[] = []
    for (const line of output.split('\n')) {
        if (!line || line.startsWith('##')) continue
        const x = line[0]
        const y = line[1]
        const rest = line.slice(3)
        const path = rest.includes(' -> ') ? rest.split(' -> ').pop()! : rest
        if (x === '?' && y === '?') changes.push({ path, kind: 'untracked', staged: false })
        else changes.push({ path, kind: STATUS_KINDS[x !== ' ' ? x : y] ?? 'modified', staged: x !== ' ' })
    }
    return changes
}

export async function readGitState(issueId: string): Promise<IssueGitState | null> {
    const meta = await readMeta(issueId)
    if (!meta || meta.kind !== 'git' || meta.error) return null
    const worktree = issueWorktreeDir(issueId)
    if (!(await isWorktree(worktree))) return null
    const [branchName, head, porcelain] = await Promise.all([
        git(worktree, ['rev-parse', '--abbrev-ref', 'HEAD']).then(s => s.trim()),
        git(worktree, ['rev-parse', '--short', 'HEAD']).then(s => s.trim()).catch(() => null),
        git(worktree, ['status', '--porcelain=v1', '--untracked-files=all']),
    ])
    const base = meta.baseCommit
    const ahead = base ? Number((await git(worktree, ['rev-list', '--count', `${base}..HEAD`]).catch(() => '0')).trim()) || 0 : 0
    const working = parsePorcelain(porcelain)
    const committed = base
        ? (await git(worktree, ['diff', '--name-status', base, 'HEAD']).catch(() => ''))
              .split('\n')
              .filter(Boolean)
              .map(line => {
                  const [status, ...paths] = line.split('\t')
                  return { path: paths[paths.length - 1], kind: STATUS_KINDS[status[0]] ?? 'modified', staged: true } satisfies IssueFileChange
              })
        : []
    const byPath = new Map<string, IssueFileChange>()
    for (const change of [...committed, ...working]) byPath.set(change.path, change)
    let diff = base ? await git(worktree, ['diff', '--no-color', '--no-ext-diff', base]).catch(() => '') : await git(worktree, ['diff', '--no-color', '--no-ext-diff', 'HEAD']).catch(() => '')
    for (const change of working.filter(c => c.kind === 'untracked').slice(0, 50)) {
        diff += await run('git', ['diff', '--no-color', '--no-index', '--', '/dev/null', change.path], { cwd: worktree, env: gitEnv(), timeout: GIT_TIMEOUT_MS, maxBuffer: 10_000_000 })
            .then(r => r.stdout)
            .catch((err: { stdout?: string }) => err.stdout ?? '')
    }
    const diffTruncated = diff.length > DIFF_MAX_CHARS
    return {
        repository: maskRepository(meta.repository ?? ''),
        branch: branchName === 'HEAD' ? (meta.branch ?? 'HEAD') : branchName,
        baseBranch: meta.baseBranch,
        head,
        ahead,
        changes: [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path)),
        dirty: working.length > 0,
        diff: diffTruncated ? diff.slice(0, DIFF_MAX_CHARS) : diff,
        diffTruncated,
    }
}

export async function readIssueTasks(issueId: string): Promise<DelegatedTask[]> {
    try {
        return JSON.parse(await readFile(issueTasksPath(issueId), 'utf8')) as DelegatedTask[]
    } catch {
        return []
    }
}

const TASKS_KEPT = 200

export async function recordIssueTask(issueId: string, task: DelegatedTask): Promise<void> {
    await withWorkspaceLock(`tasks:${issueId}`, async () => {
        if (!existsSync(issueDir(issueId))) return
        const tasks = await readIssueTasks(issueId)
        const index = tasks.findIndex(t => t.id === task.id)
        if (index >= 0) tasks[index] = task
        else tasks.push(task)
        await writeJson(issueTasksPath(issueId), tasks.slice(-TASKS_KEPT))
    })
}

export async function readIssueWorkspaceState(issueId: string): Promise<IssueWorkspaceState | null> {
    const meta = await readMeta(issueId)
    if (!meta) return null
    const [gitState, tasks] = await Promise.all([readGitState(issueId).catch(err => (logger.warn({ issue: meta.ref, err: gitFailure(err) }, 'issue workspace: git state unreadable'), null)), readIssueTasks(issueId)])
    return { issueId, kind: meta.kind, error: meta.error, git: gitState, tasks, createdAt: meta.createdAt }
}

// A worktree of its own for one delegated task, on a branch cut from the issue branch's last commit,
// so independent tasks never edit the same files at once. Its changes reach the issue branch only
// when the coworker merges that branch.
export async function addTaskWorktree(issueId: string, taskId: string, index: number): Promise<{ workDir: string; branch: string }> {
    const meta = await readMeta(issueId)
    if (!meta || meta.kind !== 'git' || meta.error || !meta.branch) throw new Error('This issue has no git worktree to cut a separate one from.')
    const path = taskWorktreeDir(issueId, taskId)
    const branch = `${meta.branch}-task-${index}-${taskId.slice(0, 6).toLowerCase()}`
    return withWorkspaceLock(`issue:${issueId}`, async () => {
        await addWorktree(issueWorktreeDir(issueId), path, branch, meta.branch!)
        return { workDir: path, branch }
    })
}

export class WorkspaceDirtyError extends Error {}

async function unsavedWork(worktree: string, engineClone: boolean): Promise<string | null> {
    if ((await git(worktree, ['status', '--porcelain=v1', '--untracked-files=all'])).trim()) return 'uncommitted changes'
    if (engineClone && (await git(worktree, ['rev-list', '--count', 'HEAD', '--not', '--remotes']).catch(() => '1')).trim() !== '0') return 'commits that were never pushed'
    return null
}

async function taskWorktrees(issueId: string): Promise<string[]> {
    const dir = resolve(issueDir(issueId), 'tasks')
    const names = await readdir(dir).catch(() => [] as string[])
    const found: string[] = []
    for (const name of names) if (await isWorktree(resolve(dir, name))) found.push(resolve(dir, name))
    return found
}

// Removes the worktrees only when nothing would be lost: no uncommitted change in the issue worktree
// nor in any separate task worktree, and, for a clone the engine made, no commit the remote does not
// have. The branches themselves stay in the repository. `force` is a person's explicit choice after
// being told what would be lost.
export async function removeIssueWorkspace(issueId: string, { force = false } = {}): Promise<void> {
    const meta = await readMeta(issueId)
    if (!meta) return
    await withWorkspaceLock(`issue:${issueId}`, async () => {
        const engineClone = !!meta.source?.startsWith(reposDir())
        const worktrees = meta.kind === 'git' && meta.source ? [...(await taskWorktrees(issueId)), ...((await isWorktree(issueWorktreeDir(issueId))) ? [issueWorktreeDir(issueId)] : [])] : []
        if (!force) {
            for (const worktree of worktrees) {
                const reason = await unsavedWork(worktree, engineClone)
                if (reason) throw new WorkspaceDirtyError(`${worktree === issueWorktreeDir(issueId) ? 'The worktree' : 'A delegated task worktree'} has ${reason}.`)
            }
            if (existsSync(issueFilesDir(issueId)) && (await stat(issueFilesDir(issueId))).isDirectory() && (await readdir(issueFilesDir(issueId))).length > 0) throw new WorkspaceDirtyError('The issue folder still holds files.')
        }
        for (const worktree of worktrees) await git(meta.source!, ['worktree', 'remove', ...(force ? ['--force'] : []), worktree])
        await rm(issueDir(issueId), { recursive: true, force: true })
    })
}
