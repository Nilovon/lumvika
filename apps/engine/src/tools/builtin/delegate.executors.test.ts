import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { vi } from 'vitest'

process.env.LUMVIKA_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'lumvika-delegate-exec-'))
process.env.LUMVIKA_API_KEY = ''

type Child = { id: string; config: any; workDir?: string }
type Script = { text?: string; gate?: Promise<void> }

const state = vi.hoisted(() => ({
    started: [] as Array<{ child: Child; prompt: string }>,
    script: (_prompt: string): Script => ({ text: 'done' }),
    active: 0,
    maxActive: 0,
    connections: [] as Array<{ id: string; config: any; env: Record<string, string> }>,
    usable: new Set<string>(),
    latchedPlan: new Set<string>(),
}))

vi.mock('../../runtime/loop.js', () => ({
    runAgent: async (child: Child, _sessionId: string, prompt: string) => {
        state.started.push({ child, prompt })
        const script = state.script(prompt)
        state.active += 1
        state.maxActive = Math.max(state.maxActive, state.active)
        async function* stream() {
            try {
                await script.gate
                if (script.text) yield { type: 'text-delta', text: script.text }
                yield { type: 'finish-step' }
            } finally {
                state.active -= 1
            }
        }
        return { runId: `run-${state.started.length}`, result: { fullStream: stream() }, settled: Promise.resolve() }
    },
}))

vi.mock('../../connections/registry.js', async importOriginal => ({
    ...(await importOriginal<object>()),
    listConnections: async () => state.connections,
}))

vi.mock('../../agents/availability.js', async importOriginal => ({
    ...(await importOriginal<object>()),
    isUsable: (connection: { id: string } | null, model: string) => !!connection && state.usable.has(`${connection.id}:${model}`),
    defaultModelOf: (connection: { config: { models: string[] } }) => connection.config.models[0],
}))

vi.mock('../../connections/plan-limits.js', async importOriginal => ({
    ...(await importOriginal<object>()),
    isPlanLimitLatched: (id: string) => state.latchedPlan.has(id),
}))

const { beforeAll, beforeEach, describe, expect, it } = await import('vitest')
const { migrate } = await import('../../db/migrate.js')
const { agentConfigSchema } = await import('../../agents/types.js')
const { delegateTools, buildHandoff } = await import('./delegate.js')
const { ensureIssueWorkspace, readIssueTasks } = await import('../../runtime/issue-workspace.js')

const connection = (id: string, provider: string, name: string, models: string[], env: Record<string, string> = {}) => ({ id, config: { name, provider, models, extraModels: [] }, env })

function ctxWith(extra: Record<string, unknown> = {}, delegation = { autoSelect: false, executors: [] as string[] }) {
    const writes: any[] = []
    const config = agentConfigSchema.parse({ name: 'lead', model: null, tools: { cards: true, askUser: true }, delegation })
    const ctx = {
        agent: { id: 'lead', config, soul: 'Lead soul', install: '', env: { GITHUB_TOKEN: 'ghp_supersecretvalue123' }, resolved: { connection: { id: 'own', config: { name: 'Own' }, env: { OPENROUTER_API_KEY: 'sk-or-ownsecret-999' } } } },
        sessionId: 's',
        runId: 'parent-run',
        logger: { warn() {}, info() {}, error() {}, debug() {} },
        provider: 'openrouter',
        model: 'acme/large',
        writer: { write: (part: unknown) => writes.push(part) },
        partialResults: [],
        ...extra,
    } as any
    return { ctx, writes }
}

const delegate = async (ctx: any, tasks: Array<Record<string, unknown>>, abortSignal?: AbortSignal): Promise<string> => (await (delegateTools(ctx).delegate_tasks as any).execute({ tasks }, { toolCallId: 'call-1', messages: [], abortSignal })) as string

beforeAll(async () => {
    await migrate()
})

beforeEach(() => {
    state.started.length = 0
    state.script = () => ({ text: 'done' })
    state.active = 0
    state.maxActive = 0
    state.connections = [connection('own', 'openrouter', 'Own', ['acme/large']), connection('codex-1', 'codex', 'Codex', ['gpt-5.5']), connection('claude-1', 'claude', 'Claude Code', ['claude-sonnet-5-5'])]
    state.usable = new Set(['own:acme/large', 'codex-1:gpt-5.5', 'claude-1:claude-sonnet-5-5'])
    state.latchedPlan = new Set()
})

describe('choosing an executor', () => {
    it('runs a task named for an executor on that connection and model, still locked down', async () => {
        const { ctx } = ctxWith()
        const out = await delegate(ctx, [{ task: 'Review the CSV export', executor: 'codex' }])
        const { child } = state.started[0]
        expect(child.config).toMatchObject({ connectionId: 'codex-1', provider: 'codex', model: 'gpt-5.5', tools: { delegate: false, callAgent: false, work: false, askUser: false }, delegation: { autoSelect: false } })
        expect(out).toContain('Executor: Codex (gpt-5.5)')
    })

    it('never swaps a named executor that cannot run for another one', async () => {
        state.usable.delete('codex-1:gpt-5.5')
        const { ctx } = ctxWith({}, { autoSelect: true, executors: ['claude-1'] })
        const out = await delegate(ctx, [{ task: 'Review', executor: 'codex' }])
        expect(state.started).toHaveLength(0)
        expect(out).toMatch(/not delegated: .*cannot run gpt-5\.5.*not replaced by another executor/)
    })

    it('refuses an executor whose subscription hit its limit', async () => {
        state.latchedPlan.add('claude-1')
        const { ctx } = ctxWith()
        const out = await delegate(ctx, [{ task: 'Review', executor: 'Claude Code' }])
        expect(state.started).toHaveLength(0)
        expect(out).toMatch(/usage limit/)
    })

    it('refuses an executor that is not configured', async () => {
        const { ctx } = ctxWith()
        const out = await delegate(ctx, [{ task: 'Review', executor: 'gemini' }])
        expect(out).toMatch(/no executor named "gemini"/)
    })

    it('stays on the coworker model when nothing is named and no rule is on', async () => {
        const { ctx } = ctxWith()
        await delegate(ctx, [{ task: 'Summarise' }])
        expect(state.started[0].child.config).toMatchObject({ connectionId: 'own', provider: 'openrouter', model: 'acme/large' })
    })

    it('picks only within the rule the owner switched on, in its order, skipping what cannot run', async () => {
        state.usable.delete('claude-1:claude-sonnet-5-5')
        const { ctx } = ctxWith({}, { autoSelect: true, executors: ['claude-1', 'codex-1'] })
        await delegate(ctx, [{ task: 'Review' }])
        expect(state.started[0].child.config.connectionId).toBe('codex-1')
    })

    it('lists only the executors that can run', async () => {
        state.usable.delete('claude-1:claude-sonnet-5-5')
        const { ctx } = ctxWith()
        const listed = JSON.parse(await (delegateTools(ctx).delegate_executors as any).execute({}, { toolCallId: 'x', messages: [] }))
        expect(listed.executors.map((e: { connectionId: string }) => e.connectionId)).toEqual(['own', 'codex-1'])
        expect(listed.rule.autoSelect).toBe(false)
    })
})

describe('the handoff', () => {
    it('carries goal, context, working directory, constraints, expected result and criteria', () => {
        const text = buildHandoff({ task: 'Check the export', context: 'Uses papaparse', constraints: 'Read only', expectedResult: 'Findings', acceptanceCriteria: ['Each finding names a file'] }, '/data/issues/x/repo', null, [])
        for (const heading of ['## Goal', '## Context', '## Working directory', '## Constraints', '## Expected result', '## Acceptance criteria']) expect(text).toContain(heading)
        expect(text).toContain('/data/issues/x/repo')
    })

    it('never carries a secret of the coworker or of its connection', async () => {
        const { ctx } = ctxWith()
        await delegate(ctx, [{ task: 'Push with ghp_supersecretvalue123', context: 'key sk-or-ownsecret-999', constraints: 'none', executor: 'codex' }])
        expect(state.started[0].prompt).not.toContain('ghp_supersecretvalue123')
        expect(state.started[0].prompt).not.toContain('sk-or-ownsecret-999')
        expect(state.started[0].prompt).toContain('***')
    })
})

describe('on an issue workspace', () => {
    it('runs coding tasks in the shared worktree one at a time, in that worktree', async () => {
        const issueId = `iss-${Date.now()}`
        const ws = await ensureIssueWorkspace({ issueId, ref: 'ENG-1' })
        const { ctx } = ctxWith({ issue: { id: issueId, ref: 'ENG-1', workDir: ws.workDir, kind: 'git' } })
        let release!: () => void
        const gate = new Promise<void>(done => (release = done))
        state.script = prompt => (prompt.includes('first') ? { text: 'a', gate } : { text: 'b' })
        const pending = delegate(ctx, [{ task: 'first edit' }, { task: 'second edit' }])
        await new Promise(r => setTimeout(r, 30))
        expect(state.started).toHaveLength(1)
        release()
        await pending
        expect(state.maxActive).toBe(1)
        expect(state.started.map(s => s.child.workDir)).toEqual([ws.workDir, ws.workDir])
    })

    it('records who runs each task and how it ended, for the workspace view', async () => {
        const issueId = `iss-rec-${Date.now()}`
        const ws = await ensureIssueWorkspace({ issueId, ref: 'OPS-2' })
        const { ctx } = ctxWith({ issue: { id: issueId, ref: 'OPS-2', workDir: ws.workDir, kind: 'files' } })
        await delegate(ctx, [{ task: 'Review the export', executor: 'codex', title: 'Review' }])
        await new Promise(r => setTimeout(r, 20))
        const [task] = await readIssueTasks(issueId)
        expect(task).toMatchObject({ title: 'Review', status: 'done', selection: 'explicit', executor: { connectionId: 'codex-1', model: 'gpt-5.5' }, runId: 'parent-run' })
        expect(task.result).toContain('done')
    })

    it('stops what is left when the calling run is stopped', async () => {
        const issueId = `iss-stop-${Date.now()}`
        const ws = await ensureIssueWorkspace({ issueId, ref: 'ENG-3' })
        const controller = new AbortController()
        const { ctx } = ctxWith({ issue: { id: issueId, ref: 'ENG-3', workDir: ws.workDir, kind: 'git' }, abortSignal: controller.signal })
        let release!: () => void
        const gate = new Promise<void>(done => (release = done))
        state.script = prompt => (prompt.includes('first') ? { text: 'a', gate } : { text: 'b' })
        const pending = delegate(ctx, [{ task: 'first edit' }, { task: 'second edit' }])
        await new Promise(r => setTimeout(r, 30))
        controller.abort()
        release()
        const out = await pending
        expect(state.started).toHaveLength(1)
        expect(out).toContain('the calling run was stopped')
        await new Promise(r => setTimeout(r, 20))
        expect((await readIssueTasks(issueId)).map(t => t.status)).toContain('stopped')
    })
})
