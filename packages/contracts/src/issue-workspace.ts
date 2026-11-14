import { z } from 'zod'
import { issuePrioritySchema, workMemberRefSchema } from './work.js'

// An issue drafted from a coworker conversation ("Continue as issue"): what the person reviews and
// edits before it is created. The acceptance criteria end up in the description, under their own
// heading, so every coworker that reads the issue reads them.
export const issueDraftSchema = z.object({
    title: z.string().trim().min(1).max(300),
    description: z.string().max(20_000),
    acceptanceCriteria: z.array(z.string().trim().min(1).max(500)).max(20),
})
export type IssueDraft = z.infer<typeof issueDraftSchema>

export const ACCEPTANCE_CRITERIA_HEADING = '## Acceptance criteria'

export const createIssueFromConversationInputSchema = z.object({
    sessionId: z.string().min(1),
    // Made once per draft by the browser: a second click, a retry or a second tab creates nothing new.
    originKey: z.string().min(8).max(100),
    projectId: z.string().min(1),
    title: z.string().trim().min(1, { message: 'titleRequired' }).max(300, { message: 'textTooLong' }),
    description: z.string().max(80_000, { message: 'textTooLong' }),
    acceptanceCriteria: z.array(z.string().trim().min(1).max(500)).max(20),
    priority: issuePrioritySchema.optional(),
    assignee: workMemberRefSchema.nullable(),
})
export type CreateIssueFromConversationInput = z.input<typeof createIssueFromConversationInputSchema>

export function issueDescriptionWithCriteria(description: string, criteria: readonly string[]): string {
    const body = description.trim()
    if (criteria.length === 0) return body
    const list = criteria.map(line => `- [ ] ${line}`).join('\n')
    return body ? `${body}\n\n${ACCEPTANCE_CRITERIA_HEADING}\n\n${list}` : `${ACCEPTANCE_CRITERIA_HEADING}\n\n${list}`
}

// The issues a conversation is linked to: the ones continued from it, and the one it works on.
export const conversationIssueLinkSchema = z.object({
    issueId: z.string(),
    ref: z.string(),
    title: z.string(),
    status: z.string(),
    relation: z.enum(['origin', 'run']),
})
export type ConversationIssueLink = z.infer<typeof conversationIssueLinkSchema>

// What a delegated subtask runs on: a box connection the owner set up, and one of its models.
export const delegateExecutorSchema = z.object({
    connectionId: z.string(),
    name: z.string(),
    provider: z.string(),
    model: z.string(),
})
export type DelegateExecutor = z.infer<typeof delegateExecutorSchema>

export const DELEGATED_TASK_STATUSES = ['queued', 'waiting', 'running', 'done', 'error', 'stopped'] as const
export type DelegatedTaskStatus = (typeof DELEGATED_TASK_STATUSES)[number]

// `shared`: in the issue's own worktree or folder, one task at a time. `separate`: a worktree and a
// branch of its own, cut from the issue branch's last commit, so tasks run side by side.
export const DELEGATED_TASK_ISOLATIONS = ['shared', 'separate'] as const
export type DelegatedTaskIsolation = (typeof DELEGATED_TASK_ISOLATIONS)[number]

// One subtask a coworker handed to an executor while working on an issue, as the issue's workspace
// keeps it on the engine. Never holds a secret: the handoff is scrubbed before it is written.
export const delegatedTaskSchema = z.object({
    id: z.string(),
    runId: z.string().nullable(),
    delegatedBy: z.string(),
    title: z.string(),
    goal: z.string(),
    executor: delegateExecutorSchema,
    // Picked by the coworker by name, or by the delegation rule the owner switched on.
    selection: z.enum(['explicit', 'rule', 'own']),
    isolation: z.enum(DELEGATED_TASK_ISOLATIONS),
    branch: z.string().nullable(),
    status: z.enum(DELEGATED_TASK_STATUSES),
    error: z.string().nullable(),
    result: z.string().nullable(),
    createdAt: z.string(),
    startedAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
})
export type DelegatedTask = z.infer<typeof delegatedTaskSchema>

export const ISSUE_CHANGE_KINDS = ['added', 'modified', 'deleted', 'renamed', 'untracked'] as const
export type IssueChangeKind = (typeof ISSUE_CHANGE_KINDS)[number]

export const issueFileChangeSchema = z.object({
    path: z.string(),
    kind: z.enum(ISSUE_CHANGE_KINDS),
    staged: z.boolean(),
})
export type IssueFileChange = z.infer<typeof issueFileChangeSchema>

export const issueGitStateSchema = z.object({
    // The repository as the project names it, with any credential in the URL masked.
    repository: z.string(),
    branch: z.string(),
    baseBranch: z.string().nullable(),
    head: z.string().nullable(),
    // Commits on the branch past the point it was cut from.
    ahead: z.number().int().nonnegative(),
    changes: z.array(issueFileChangeSchema),
    // Uncommitted changes, untracked files included: removing the worktree would lose them.
    dirty: z.boolean(),
    // Unified diff of the branch and its working tree against where it was cut from, cut short past a size.
    diff: z.string(),
    diffTruncated: z.boolean(),
})
export type IssueGitState = z.infer<typeof issueGitStateSchema>

export const issueWorkspaceStateSchema = z.object({
    issueId: z.string(),
    kind: z.enum(['files', 'git']),
    // The repository could not be prepared: why, as the engine said it.
    error: z.string().nullable(),
    git: issueGitStateSchema.nullable(),
    tasks: z.array(delegatedTaskSchema),
    createdAt: z.string(),
})
export type IssueWorkspaceState = z.infer<typeof issueWorkspaceStateSchema>

export const issueTerminalInputSchema = z.object({ command: z.string().trim().min(1).max(4000) })
export const issueTerminalResultSchema = z.object({
    command: z.string(),
    exitCode: z.number().int().nullable(),
    stdout: z.string(),
    stderr: z.string(),
    timedOut: z.boolean(),
    durationMs: z.number().int().nonnegative(),
})
export type IssueTerminalResult = z.infer<typeof issueTerminalResultSchema>
