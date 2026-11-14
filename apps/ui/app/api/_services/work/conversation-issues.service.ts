import 'server-only'

import { createIssueFromConversationInputSchema, formatIssueRef, issueDescriptionWithCriteria, type ConversationIssueLink, type CreateIssueFromConversationInput, type IssueDraft, type WorkAuthor } from '@lumvika/contracts'

import { assertSessionInWorkspace, type Actor } from '@/app/api/_auth/access'
import { assertProjectAccess, visibleProjectIds } from '@/app/api/_auth/project-access'
import { createIssue, getIssue, type IssueRecord } from '@/app/api/_services/work/issues.service'
import { assertAssignableBy, parseWorkInput } from '@/app/api/_services/work/refs'
import { getWorkspaceConnection } from '@/app/api/_services/workspace-engine.service'
import * as engine from '@/lib/engine/client'
import { AppError } from '@/lib/i18n/action-error'
import { selectMany, selectMaybeSingle, serviceScope } from '@/lib/db'

const LINKS_LIMIT = 20

export type ConversationDraft = { draft: IssueDraft; agentId: string; sessionTitle: string }

// A draft of the issue that continues a coworker conversation, written by that coworker's model from
// what was said. Nothing is created: the person reviews it, picks the project and confirms.
export async function draftIssueFromConversation(actor: Actor, sessionId: string): Promise<ConversationDraft> {
    const session = await assertSessionInWorkspace(sessionId, actor)
    if (!session.engine_agent_id || !session.engine_session_id) throw new AppError('sessionNotFound')
    const { data: row } = await selectMaybeSingle(serviceScope(), 'sessions', ['title'] as const, { id: sessionId })
    const conn = await getWorkspaceConnection(actor.workspaceId)
    try {
        const draft = await engine.draftIssueFromSession(conn, session.engine_agent_id, session.engine_session_id)
        return { draft, agentId: session.agent_id, sessionTitle: row?.title ?? '' }
    } catch (err) {
        if (err instanceof engine.EngineRequestError && err.status === 404) throw new AppError('engineTooOldForIssueWorkspaces')
        if (err instanceof engine.EngineRequestError && err.status === 422) throw new AppError('issueDraftFailed')
        throw err
    }
}

// The issue a person confirmed from a draft, linked to the conversation it came from. Assigned to a
// coworker, it starts in todo, so the existing issue run picks it up at once (one wake, from the
// creation). The draft's key makes the call safe to repeat: a double click, a retry after a lost
// answer or a second tab all land on the issue the first call made.
export async function createIssueFromConversation(actor: Actor, author: WorkAuthor, input: CreateIssueFromConversationInput): Promise<IssueRecord> {
    const fields = parseWorkInput(createIssueFromConversationInputSchema, input)
    await assertSessionInWorkspace(fields.sessionId, actor)
    await assertProjectAccess(fields.projectId, 'use', actor)
    await assertAssignableBy(actor, fields.assignee)
    const scope = { workspaceId: actor.workspaceId }

    const { data: existing } = await selectMaybeSingle(serviceScope(), 'issues', ['id'] as const, { workspace_id: scope.workspaceId, origin_key: fields.originKey })
    const already = existing ? await getIssue(scope, existing.id) : null
    if (already) return already

    const description = issueDescriptionWithCriteria(fields.description, fields.acceptanceCriteria)
    return createIssue(
        scope,
        author,
        {
            projectId: fields.projectId,
            title: fields.title,
            description: description || null,
            priority: fields.priority,
            assignee: fields.assignee,
            status: fields.assignee?.kind === 'agent' ? 'todo' : 'backlog',
        },
        { sessionId: fields.sessionId, key: fields.originKey },
    )
}

// The issues a conversation is linked to, both ways: those continued from it, and the one it is the
// working conversation of. Only the projects the person can see.
export async function conversationIssueLinks(actor: Actor, sessionId: string): Promise<ConversationIssueLink[]> {
    await assertSessionInWorkspace(sessionId, actor)
    const db = serviceScope()
    const [{ data: origin }, { data: worked }] = await Promise.all([
        selectMany(db, 'issues', ['id', 'project_id', 'number', 'title', 'status'] as const, { workspace_id: actor.workspaceId, origin_session_id: sessionId }, { column: 'created_at', ascending: false }, LINKS_LIMIT),
        selectMany(db, 'issues', ['id', 'project_id', 'number', 'title', 'status'] as const, { workspace_id: actor.workspaceId, session_id: sessionId }, undefined, LINKS_LIMIT),
    ])
    const visible = await visibleProjectIds(actor)
    const rows = [...(origin ?? []).map(issue => ({ issue, relation: 'origin' as const })), ...(worked ?? []).map(issue => ({ issue, relation: 'run' as const }))].filter(({ issue }) => visible === 'all' || visible.has(issue.project_id))
    if (rows.length === 0) return []
    const { data: projects } = await selectMany(db, 'projects', ['id', 'key'] as const, { workspace_id: actor.workspaceId, id: [...new Set(rows.map(row => row.issue.project_id))] })
    const keyOf = new Map((projects ?? []).map(project => [project.id, project.key]))
    return rows.flatMap(({ issue, relation }) => (keyOf.has(issue.project_id) ? [{ issueId: issue.id, ref: formatIssueRef(keyOf.get(issue.project_id)!, issue.number), title: issue.title, status: issue.status, relation }] : []))
}
