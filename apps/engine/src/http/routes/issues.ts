import { exec } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { Hono } from 'hono'
import type { Context } from 'hono'
import { issueTerminalInputSchema, type IssueTerminalResult } from '@lumvika/contracts'
import { pathSegment } from '../../config/paths.js'
import { childProcessEnv } from '../../lib/child-env.js'
import { issueFilesDir, issueWorktreeDir, readIssueWorkspaceState, removeIssueWorkspace, WorkspaceDirtyError } from '../../runtime/issue-workspace.js'
import { assertCommandAllowed } from '../../tools/sandbox.js'
import { createFilesRouter } from './files.js'

const execAsync = promisify(exec)
const TERMINAL_TIMEOUT_MS = 120_000
const TERMINAL_OUTPUT_MAX = 200_000

// The folder a person browses on the issue: the worktree when the issue has one, its own folder otherwise.
export function issueRoot(issueId: string): string | null {
    const worktree = issueWorktreeDir(issueId)
    if (existsSync(resolve(worktree, '.git'))) return worktree
    const files = issueFilesDir(issueId)
    return existsSync(files) ? files : null
}

const issueIdOf = (c: Context) => pathSegment(c.req.param('issueId') ?? '', 'issue id')

export const issueRoutes = new Hono()

issueRoutes.get('/:issueId/workspace', async c => {
    const state = await readIssueWorkspaceState(issueIdOf(c))
    if (!state) return c.json({ error: 'no workspace' }, 404)
    return c.json(state)
})

issueRoutes.delete('/:issueId/workspace', async c => {
    try {
        await removeIssueWorkspace(issueIdOf(c), { force: c.req.query('force') === '1' })
        return c.json({ removed: true })
    } catch (err) {
        if (err instanceof WorkspaceDirtyError) return c.json({ error: err.message, dirty: true }, 409)
        throw err
    }
})

// A command a person runs in the issue's folder, the way shell_exec runs one: the same policy, the
// same environment without the engine's own configuration, no terminal attached.
issueRoutes.post('/:issueId/terminal', async c => {
    const root = issueRoot(issueIdOf(c))
    if (!root) return c.json({ error: 'no workspace' }, 404)
    const parsed = issueTerminalInputSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: 'invalid command' }, 400)
    const { command } = parsed.data
    try {
        assertCommandAllowed(command)
    } catch (err) {
        return c.json({ error: (err as Error).message }, 400)
    }
    const startedAt = Date.now()
    const env = childProcessEnv({ LUMVIKA_WORKSPACE: root, GIT_TERMINAL_PROMPT: '0' })
    const cut = (text: string) => (text.length > TERMINAL_OUTPUT_MAX ? `${text.slice(0, TERMINAL_OUTPUT_MAX)}\n[output cut]` : text)
    try {
        const { stdout, stderr } = await execAsync(command, { cwd: root, env, timeout: TERMINAL_TIMEOUT_MS, maxBuffer: 10_000_000 })
        return c.json({ command, exitCode: 0, stdout: cut(stdout), stderr: cut(stderr), timedOut: false, durationMs: Date.now() - startedAt } satisfies IssueTerminalResult)
    } catch (e) {
        const err = e as { code?: number; killed?: boolean; signal?: string; stdout?: string; stderr?: string; message: string }
        const timedOut = err.killed === true && err.signal === 'SIGTERM'
        return c.json({ command, exitCode: typeof err.code === 'number' ? err.code : null, stdout: cut(err.stdout ?? ''), stderr: cut(err.stderr ?? err.message), timedOut, durationMs: Date.now() - startedAt } satisfies IssueTerminalResult)
    }
})

const filesRouter = createFilesRouter(c => issueRoot(issueIdOf(c)) ?? issueFilesDir(issueIdOf(c)))
const requireRoot = async (c: Context, next: () => Promise<void>) => {
    if (!issueRoot(issueIdOf(c))) return c.json({ error: 'no workspace' }, 404)
    await next()
}
issueRoutes.use('/:issueId/files', requireRoot)
issueRoutes.use('/:issueId/files/*', requireRoot)
issueRoutes.route('/:issueId/files', filesRouter)
