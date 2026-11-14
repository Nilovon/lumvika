import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.LUMVIKA_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'lumvika-issue-ws-'))

const { beforeEach, describe, expect, it } = await import('vitest')
const { ensureIssueWorkspace, readIssueWorkspaceState, removeIssueWorkspace, addTaskWorktree, recordIssueTask, readIssueTasks, withWorkspaceLock, maskRepository, branchFor, parsePorcelain, WorkspaceDirtyError } = await import('./issue-workspace.js')

const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })

// A repository someone works in on the engine's machine, with a change of theirs not committed yet.
function localRepository(): string {
    const dir = mkdtempSync(resolve(tmpdir(), 'lumvika-source-'))
    gitIn(dir, 'init', '-q', '-b', 'main')
    writeFileSync(resolve(dir, 'export.ts'), 'export const rows = []\n')
    gitIn(dir, 'add', '.')
    gitIn(dir, 'commit', '-q', '-m', 'init')
    writeFileSync(resolve(dir, 'export.ts'), 'export const rows = [1] // in progress\n')
    writeFileSync(resolve(dir, 'notes.txt'), 'mine\n')
    return dir
}

let n = 0
const nextIssue = () => `issue-${++n}`

describe('ensureIssueWorkspace', () => {
    beforeEach(() => {
        n += 10
    })

    it('gives an issue without a repository a folder of its own', async () => {
        const issueId = nextIssue()
        const ws = await ensureIssueWorkspace({ issueId, ref: 'OPS-1' })
        expect(ws).toMatchObject({ kind: 'files', branch: null, error: null })
        expect(existsSync(ws.workDir)).toBe(true)
        const state = await readIssueWorkspaceState(issueId)
        expect(state).toMatchObject({ kind: 'files', git: null, tasks: [] })
    })

    it('cuts a worktree on a branch of its own and leaves the local changes of the source untouched', async () => {
        const source = localRepository()
        const issueId = nextIssue()
        const ws = await ensureIssueWorkspace({ issueId, ref: 'ENG-12', repository: { repository: source, baseBranch: null } })
        expect(ws).toMatchObject({ kind: 'git', branch: 'lumvika/eng-12', error: null })
        expect(readFileSync(resolve(ws.workDir, 'export.ts'), 'utf8')).toBe('export const rows = []\n')
        expect(readFileSync(resolve(source, 'export.ts'), 'utf8')).toBe('export const rows = [1] // in progress\n')
        expect(readFileSync(resolve(source, 'notes.txt'), 'utf8')).toBe('mine\n')
        expect(gitIn(source, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('main')
    })

    it('finds the same worktree and branch again on a later run, with the work done so far', async () => {
        const source = localRepository()
        const issueId = nextIssue()
        const first = await ensureIssueWorkspace({ issueId, ref: 'ENG-13', repository: { repository: source, baseBranch: 'main' } })
        writeFileSync(resolve(first.workDir, 'csv.ts'), 'export {}\n')
        const again = await ensureIssueWorkspace({ issueId, ref: 'ENG-13', repository: { repository: source, baseBranch: 'main' } })
        expect(again.workDir).toBe(first.workDir)
        expect(existsSync(resolve(again.workDir, 'csv.ts'))).toBe(true)
    })

    it('gives two issues of one repository two worktrees and two branches', async () => {
        const source = localRepository()
        const a = await ensureIssueWorkspace({ issueId: nextIssue(), ref: 'ENG-20', repository: { repository: source, baseBranch: null } })
        const b = await ensureIssueWorkspace({ issueId: nextIssue(), ref: 'ENG-21', repository: { repository: source, baseBranch: null } })
        expect(a.workDir).not.toBe(b.workDir)
        expect(a.branch).not.toBe(b.branch)
    })

    it('says why when the repository cannot be used, and still gives the issue a folder', async () => {
        const issueId = nextIssue()
        const ws = await ensureIssueWorkspace({ issueId, ref: 'ENG-30', repository: { repository: resolve(tmpdir(), 'no-such-repo-xyz'), baseBranch: null } })
        expect(ws.kind).toBe('files')
        expect(ws.error).toMatch(/does not exist/)
        expect((await readIssueWorkspaceState(issueId))?.error).toMatch(/does not exist/)
    })

    it('refuses a base branch the repository does not have', async () => {
        const ws = await ensureIssueWorkspace({ issueId: nextIssue(), ref: 'ENG-31', repository: { repository: localRepository(), baseBranch: 'release-9' } })
        expect(ws.error).toMatch(/release-9 does not exist/)
    })
})

describe('git state of an issue', () => {
    it('lists the changes of the branch and its working tree, with the diff', async () => {
        const source = localRepository()
        const issueId = nextIssue()
        const ws = await ensureIssueWorkspace({ issueId, ref: 'ENG-40', repository: { repository: source, baseBranch: null } })
        writeFileSync(resolve(ws.workDir, 'csv.ts'), 'export const csv = 1\n')
        gitIn(ws.workDir, 'add', 'csv.ts')
        gitIn(ws.workDir, 'commit', '-q', '-m', 'csv')
        writeFileSync(resolve(ws.workDir, 'export.ts'), 'export const rows = [2]\n')
        writeFileSync(resolve(ws.workDir, 'draft.md'), 'todo\n')
        const state = await readIssueWorkspaceState(issueId)
        expect(state?.git).toMatchObject({ branch: 'lumvika/eng-40', ahead: 1, dirty: true })
        expect(state?.git?.changes.map(c => [c.path, c.kind])).toEqual([
            ['csv.ts', 'added'],
            ['draft.md', 'untracked'],
            ['export.ts', 'modified'],
        ])
        expect(state?.git?.diff).toContain('+export const csv = 1')
        expect(state?.git?.diff).toContain('+export const rows = [2]')
        expect(state?.git?.diff).toContain('+todo')
    })
})

describe('removeIssueWorkspace', () => {
    it('refuses while there is uncommitted work, and removes the worktree but keeps the branch once asked', async () => {
        const source = localRepository()
        const issueId = nextIssue()
        const ws = await ensureIssueWorkspace({ issueId, ref: 'ENG-50', repository: { repository: source, baseBranch: null } })
        writeFileSync(resolve(ws.workDir, 'unsaved.ts'), 'x\n')
        await expect(removeIssueWorkspace(issueId)).rejects.toBeInstanceOf(WorkspaceDirtyError)
        expect(existsSync(resolve(ws.workDir, 'unsaved.ts'))).toBe(true)
        await removeIssueWorkspace(issueId, { force: true })
        expect(existsSync(ws.workDir)).toBe(false)
        expect(gitIn(source, 'branch', '--list', 'lumvika/eng-50').trim()).toContain('lumvika/eng-50')
        expect(readFileSync(resolve(source, 'notes.txt'), 'utf8')).toBe('mine\n')
    })

    it('refuses while a separate task worktree holds uncommitted work', async () => {
        const source = localRepository()
        const issueId = nextIssue()
        await ensureIssueWorkspace({ issueId, ref: 'ENG-52', repository: { repository: source, baseBranch: null } })
        const task = await addTaskWorktree(issueId, 'TASKDIRTY', 1)
        writeFileSync(resolve(task.workDir, 'half-done.ts'), 'x\n')
        await expect(removeIssueWorkspace(issueId)).rejects.toThrow(/delegated task worktree has uncommitted changes/)
        expect(existsSync(resolve(task.workDir, 'half-done.ts'))).toBe(true)
        await removeIssueWorkspace(issueId, { force: true })
        expect(gitIn(source, 'worktree', 'list')).not.toContain('TASKDIRTY')
    })

    it('removes a clean worktree without being forced', async () => {
        const issueId = nextIssue()
        const ws = await ensureIssueWorkspace({ issueId, ref: 'ENG-51', repository: { repository: localRepository(), baseBranch: null } })
        await removeIssueWorkspace(issueId)
        expect(existsSync(ws.workDir)).toBe(false)
    })
})

describe('separate task worktrees', () => {
    it('cuts a branch of its own from the last commit of the issue branch', async () => {
        const issueId = nextIssue()
        const ws = await ensureIssueWorkspace({ issueId, ref: 'ENG-60', repository: { repository: localRepository(), baseBranch: null } })
        writeFileSync(resolve(ws.workDir, 'committed.ts'), 'c\n')
        gitIn(ws.workDir, 'add', '.')
        gitIn(ws.workDir, 'commit', '-q', '-m', 'c')
        writeFileSync(resolve(ws.workDir, 'uncommitted.ts'), 'u\n')
        const task = await addTaskWorktree(issueId, 'TASKAB12', 1)
        expect(task.branch).toBe('lumvika/eng-60-task-1-taskab')
        expect(existsSync(resolve(task.workDir, 'committed.ts'))).toBe(true)
        expect(existsSync(resolve(task.workDir, 'uncommitted.ts'))).toBe(false)
    })

    it('refuses on an issue without a worktree', async () => {
        const issueId = nextIssue()
        await ensureIssueWorkspace({ issueId, ref: 'OPS-61' })
        await expect(addTaskWorktree(issueId, 'T1', 1)).rejects.toThrow(/no git worktree/)
    })
})

describe('delegated task records', () => {
    it('keeps one record per task, updated in place', async () => {
        const issueId = nextIssue()
        await ensureIssueWorkspace({ issueId, ref: 'OPS-70' })
        const base = { id: 't1', runId: 'r', delegatedBy: 'a', title: 'Review', goal: 'g', executor: { connectionId: 'c', name: 'Codex', provider: 'codex', model: 'gpt' }, selection: 'explicit' as const, isolation: 'shared' as const, branch: null, status: 'running' as const, error: null, result: null, createdAt: 'x', startedAt: 'x', finishedAt: null }
        await recordIssueTask(issueId, base)
        await recordIssueTask(issueId, { ...base, status: 'done', result: 'ok' })
        expect(await readIssueTasks(issueId)).toEqual([{ ...base, status: 'done', result: 'ok' }])
    })
})

describe('withWorkspaceLock', () => {
    it('runs the holders of one key one after the other', async () => {
        const order: string[] = []
        let releaseFirst!: () => void
        const gate = new Promise<void>(done => (releaseFirst = done))
        const first = withWorkspaceLock('k', async () => {
            order.push('first start')
            await gate
            order.push('first end')
        })
        const second = withWorkspaceLock('k', async () => {
            order.push('second')
        })
        await new Promise(r => setTimeout(r, 10))
        expect(order).toEqual(['first start'])
        releaseFirst()
        await Promise.all([first, second])
        expect(order).toEqual(['first start', 'first end', 'second'])
    })

    it('lets the next holder in after one that failed', async () => {
        await expect(withWorkspaceLock('f', async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
        await expect(withWorkspaceLock('f', async () => 'ran')).resolves.toBe('ran')
    })
})

describe('helpers', () => {
    it('masks the credential of a clone URL', () => {
        expect(maskRepository('https://bob:ghp_secret@github.com/acme/app.git')).toBe('https://***@github.com/acme/app.git')
        expect(maskRepository('/srv/repos/app')).toBe('/srv/repos/app')
    })

    it('names the branch after the issue', () => {
        expect(branchFor('ENG-12')).toBe('lumvika/eng-12')
    })

    it('reads porcelain status lines', () => {
        expect(parsePorcelain(' M a.ts\nA  b.ts\n?? c.ts\nR  old.ts -> new.ts\n')).toEqual([
            { path: 'a.ts', kind: 'modified', staged: false },
            { path: 'b.ts', kind: 'added', staged: true },
            { path: 'c.ts', kind: 'untracked', staged: false },
            { path: 'new.ts', kind: 'renamed', staged: true },
        ])
    })
})
