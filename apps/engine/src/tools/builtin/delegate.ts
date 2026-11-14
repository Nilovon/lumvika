import { rm } from 'node:fs/promises'
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import type { DelegatedTask } from '@lumvika/contracts'
import { createAgent } from '../../agents/factory.js'
import { unloadAgent } from '../../agents/registry.js'
import { deleteAgentIndex } from '../../db/repos/agents.js'
import { createSession } from '../../db/repos/sessions.js'
import { closeSystemDb } from '../../db/systemDb.js'
import { closeAgentDb } from '../../db/agentDb.js'
import { agentDir } from '../../config/paths.js'
import { newId } from '../../lib/ids.js'
import { scrubSecrets } from '../../lib/scrub-secrets.js'
import { runAgent } from '../../runtime/loop.js'
import type { RunContext } from '../../runtime/context.js'
import { addTaskWorktree, recordIssueTask, withWorkspaceLock } from '../../runtime/issue-workspace.js'
import { resolveExecutor, usableExecutors, type ResolvedExecutor } from './delegate-executors.js'
import {
    SUB_RUN_STOPPED_BY_USER,
    beginSubRun,
    endSubRun,
    followSubRun,
    registerSubRunStop,
    renderSubRunOutcome,
    snapshotSubRun,
    startHeartbeat,
    unregisterSubRunStop,
    type SubRunProgress,
} from './sub-run-watch.js'

const MAX_CONCURRENCY = 4
const MAX_TASKS_PER_CALL = 8
const RESULT_KEPT_CHARS = 4000

type SubProgress = SubRunProgress & { id: string; title: string; executor?: string; isolation?: 'shared' | 'separate' }

const taskSchema = z.object({
    title: z.string().optional().describe('Short label shown in the UI'),
    task: z.string().describe('The goal, self-contained'),
    context: z.string().optional().describe('Requirements, decisions, files and code involved'),
    constraints: z.string().optional().describe('What it must not do or change'),
    expectedResult: z.string().optional().describe('What it hands back (report, findings, commit, file)'),
    acceptanceCriteria: z.array(z.string()).optional().describe('Checks its result must pass'),
    executor: z.string().optional().describe("Connection id, name or provider from delegate_executors. Never replaced if it cannot run: you get the reason. Omitted: the owner's rule, else your own model."),
    model: z.string().optional().describe('Defaults to its first model.'),
    workspace: z.enum(['shared', 'separate']).optional().describe("Git issues: 'shared' (default) = the issue worktree, one at a time; 'separate' = own worktree and branch from your last commit, merge it after."),
})

type TaskInput = z.infer<typeof taskSchema>

// The handoff an executor starts from: everything it needs in one message, since it sees nothing of
// the conversation that led to it. Known secret values are taken out before it leaves the run.
export function buildHandoff(task: TaskInput, workDir: string | null, branch: string | null, secrets: readonly string[]): string {
    const parts = [`## Goal\n${task.task}`]
    if (task.context) parts.push(`## Context\n${task.context}`)
    if (workDir) parts.push(`## Working directory\n${workDir}${branch ? ` (git branch ${branch}). Commit your changes there with clear messages; never switch branches, reset or force anything.` : ''}`)
    if (task.constraints) parts.push(`## Constraints\n${task.constraints}`)
    if (task.expectedResult) parts.push(`## Expected result\n${task.expectedResult}`)
    if (task.acceptanceCriteria?.length) parts.push(`## Acceptance criteria\n${task.acceptanceCriteria.map(line => `- ${line}`).join('\n')}`)
    parts.push('End with: what you did, what you checked and how (commands and their result), what you could not do and why.')
    return scrubSecrets(parts.join('\n\n'), secrets)
}

// A child that is an exact copy of its parent, minus everything that would let it reach past its one
// task: no delegation, no peer, no board, nobody to ask, nothing published. Pinned to its executor,
// never to the box default, which could move the bill or the agent doing the work unasked.
function childConfig(ctx: RunContext, resolved: ResolvedExecutor) {
    const config = structuredClone(ctx.agent.config)
    config.name = `${ctx.agent.config.name} delegate`
    config.ephemeral = true
    config.tools.delegate = false
    config.tools.callAgent = false
    config.tools.work = false
    // A card is addressed to the user, and nobody reads a delegate's session.
    config.tools.cards = false
    // The delegate's workspace dies with its task: the shared space is the only place outside the
    // issue workspace where a file it produced survives.
    config.tools.shared = true
    config.tools.askUser = false
    config.tools.requestApproval = false
    config.tools.suggestService = false
    config.tools.requestSecret = false
    config.tools.hub = false
    config.tools.trigger = false
    config.tools.schedule = false
    config.tools.notify = false
    config.selfImprovement.enabled = false
    config.delegation = { autoSelect: false, executors: [] }
    config.connectionId = resolved.connection?.id ?? null
    config.provider = resolved.provider as typeof config.provider
    config.model = resolved.executor.model
    return config
}

export function delegateTools(ctx: RunContext): ToolSet {
    const secrets = () => [...Object.values(ctx.agent.env), ...Object.values(ctx.agent.resolved.connection?.env ?? {})]
    return {
        delegate_executors: tool({
            description: "Signed-in executors of this workspace (Claude Code, Codex, OpenCode…) with their models, and the owner's delegation rule. Call before naming one in delegate_tasks.",
            inputSchema: z.object({}),
            execute: async () => {
                const rule = ctx.agent.config.delegation
                return JSON.stringify({
                    executors: await usableExecutors(),
                    own: { connectionId: ctx.agent.resolved.connection?.id ?? null, model: ctx.model },
                    rule: rule.autoSelect ? { autoSelect: true, executors: rule.executors } : { autoSelect: false, note: 'Without an executor named, a subtask runs on your own model.' },
                })
            },
        }),
        delegate_tasks: tool({
            description:
                "Hand bounded subtasks to fresh ephemeral executors and get their results back; you stay responsible for the whole work. The executor sees nothing of your conversation: give the goal, context, constraints, expected result and acceptance criteria. Name an executor from delegate_executors (Claude Code, Codex, OpenCode…) to run a task on another agent, e.g. an independent review. Independent tasks run in parallel; in an issue's git worktree, shared-worktree tasks run one at a time. Executors inherit your tools and permissions, cannot delegate, ask the user or reach the board; files they make outside the issue workspace go in the shared space.",
            inputSchema: z.object({
                tasks: z.array(taskSchema).min(1).max(MAX_TASKS_PER_CALL).describe('Run one task, or several in parallel when they are independent'),
            }),
            execute: async ({ tasks }, { toolCallId, abortSignal }) => {
                const parentSignal = ctx.abortSignal ?? abortSignal
                const issue = ctx.issue
                const progress: SubProgress[] = tasks.map(t => ({ id: newId(), title: scrubSecrets(t.title ?? t.task.slice(0, 60), secrets()), status: 'queued', steps: 0, toolCalls: 0, failures: 0, calls: [] }))
                const records = new Map<number, DelegatedTask>()
                const emit = () => ctx.writer?.write({ type: 'data-delegate', id: toolCallId, data: { tasks: progress.map(snapshotSubRun) } })
                const persist = (index: number, patch: Partial<DelegatedTask>) => {
                    const record = records.get(index)
                    if (!record || !issue) return
                    Object.assign(record, patch)
                    void recordIssueTask(issue.id, { ...record }).catch(err => ctx.logger.warn({ err: String(err), issue: issue.ref }, 'delegated task not recorded'))
                }
                emit()

                const prepare = async (index: number): Promise<{ resolved: ResolvedExecutor; workDir: string | null; branch: string | null; lockKey: string | null } | string> => {
                    const task = tasks[index]
                    const resolved = await resolveExecutor({ executor: task.executor, model: task.model }, ctx.agent.config.delegation, { connection: ctx.agent.resolved.connection, provider: ctx.provider, model: ctx.model })
                    if ('refused' in resolved) return resolved.refused
                    progress[index].executor = resolved.executor.name
                    if (!issue) return { resolved, workDir: null, branch: null, lockKey: null }
                    const isolation = issue.kind === 'git' ? (task.workspace ?? 'shared') : 'shared'
                    progress[index].isolation = isolation
                    if (isolation === 'separate') {
                        const { workDir, branch } = await addTaskWorktree(issue.id, progress[index].id, index + 1)
                        return { resolved, workDir, branch, lockKey: null }
                    }
                    return { resolved, workDir: issue.workDir, branch: null, lockKey: issue.kind === 'git' ? `worktree:${issue.workDir}` : null }
                }

                const runDelegate = async (index: number, resolved: ResolvedExecutor, workDir: string | null, branch: string | null): Promise<string> => {
                    const task = tasks[index]
                    const current = progress[index]
                    if (parentSignal?.aborted) {
                        endSubRun(current, SUB_RUN_STOPPED_BY_USER, 'stopped')
                        persist(index, { status: 'stopped', finishedAt: new Date().toISOString(), error: SUB_RUN_STOPPED_BY_USER })
                        emit()
                        return '(not started: the calling run was stopped)'
                    }
                    beginSubRun(current)
                    persist(index, { status: 'running', startedAt: new Date().toISOString() })
                    emit()
                    const child = await createAgent({ config: childConfig(ctx, resolved), soul: ctx.agent.soul, keys: ctx.agent.env })
                    const taskSignal = registerSubRunStop(current.id)
                    try {
                        const session = await createSession(child.id, `delegated: ${task.task.slice(0, 80)}`, undefined, 'delegate')
                        const prompt = task.constraints || task.expectedResult || task.acceptanceCriteria?.length || workDir ? buildHandoff(task, workDir, branch, secrets()) : scrubSecrets(task.context ? `${task.context}\n\n---\n\n${task.task}` : task.task, secrets())
                        const run = await runAgent(workDir ? { ...child, workDir } : child, session.id, prompt)
                        const outcome = await followSubRun(run, current, { onChange: emit, parentSignal, taskSignal })
                        endSubRun(current, outcome.stopReason, outcome.stopReason === SUB_RUN_STOPPED_BY_USER ? 'stopped' : 'error')
                        emit()
                        const text = renderSubRunOutcome(outcome, current)
                        const status = current.status === 'stopped' ? 'stopped' : current.status === 'error' ? 'error' : 'done'
                        persist(index, { status, finishedAt: new Date().toISOString(), error: current.error ? scrubSecrets(current.error, secrets()) : null, result: scrubSecrets(text, secrets()).slice(0, RESULT_KEPT_CHARS) })
                        if (outcome.stopReason === undefined) ctx.partialResults?.push({ label: `Task ${index + 1} — ${current.title}`, text })
                        if (resolved.selection === 'own' && !branch) return text
                        return `Executor: ${resolved.executor.name} (${resolved.executor.model})${branch ? `, branch ${branch}` : ''}\n${text}`
                    } finally {
                        unregisterSubRunStop(current.id)
                        unloadAgent(child.id)
                        closeSystemDb(child.id)
                        closeAgentDb(child.id)
                        await deleteAgentIndex(child.id).catch(() => {})
                        await rm(agentDir(child.id), { recursive: true, force: true }).catch(() => {})
                    }
                }

                const runOne = async (index: number): Promise<string> => {
                    const current = progress[index]
                    const prepared = await prepare(index)
                    if (typeof prepared === 'string') {
                        endSubRun(current, prepared)
                        emit()
                        return `(not delegated: ${prepared})`
                    }
                    const { resolved, workDir, branch, lockKey } = prepared
                    if (issue) {
                        records.set(index, {
                            id: current.id,
                            runId: ctx.runId ?? null,
                            delegatedBy: ctx.agent.id,
                            title: scrubSecrets(current.title, secrets()),
                            goal: scrubSecrets(tasks[index].task, secrets()).slice(0, 2000),
                            executor: resolved.executor,
                            selection: resolved.selection,
                            isolation: current.isolation ?? 'shared',
                            branch,
                            status: lockKey ? 'waiting' : 'queued',
                            error: null,
                            result: null,
                            createdAt: new Date().toISOString(),
                            startedAt: null,
                            finishedAt: null,
                        })
                        persist(index, {})
                    }
                    const work = () => runDelegate(index, resolved, workDir, branch)
                    return lockKey ? withWorkspaceLock(lockKey, work) : work()
                }

                const results: string[] = new Array(tasks.length).fill('(not started: the calling run was stopped)')
                let next = 0
                const worker = async (): Promise<void> => {
                    while (next < tasks.length && !parentSignal?.aborted) {
                        const index = next++
                        try {
                            results[index] = await runOne(index)
                        } catch (err) {
                            const reason = scrubSecrets(err instanceof Error ? err.message : String(err), secrets())
                            endSubRun(progress[index], reason)
                            persist(index, { status: 'error', error: reason, finishedAt: new Date().toISOString() })
                            emit()
                            results[index] = `(error: ${reason})`
                        }
                    }
                }
                const stopHeartbeat = startHeartbeat(emit)
                try {
                    await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENCY, tasks.length) }, () => worker()))
                } finally {
                    stopHeartbeat()
                }

                return tasks.map((t, i) => `## Task ${i + 1} — ${t.title ?? t.task.slice(0, 80)}\n${results[i]}`).join('\n\n')
            },
        }),
    }
}
