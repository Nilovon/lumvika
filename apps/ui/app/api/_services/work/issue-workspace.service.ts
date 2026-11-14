import 'server-only'

import type { IssueTerminalResult, IssueWorkspaceState } from '@lumvika/contracts'

import { assertAgentAccess, type Actor } from '@/app/api/_auth/access'
import { assertIssueAccess } from '@/app/api/_auth/project-access'
import { recordActivity } from '@/app/api/_services/work/activity.service'
import { getWorkspaceConnection } from '@/app/api/_services/workspace-engine.service'
import * as engine from '@/lib/engine/client'
import type { EngineConnection } from '@/lib/engine/types'
import { AppError } from '@/lib/i18n/action-error'
import { selectMaybeSingle, serviceScope } from '@/lib/db'

export type IssueWorkspaceTarget = { conn: EngineConnection; issueId: string; agentId: string | null; actor: Actor; projectId: string }

// Who may open an issue's workspace: whoever may use the issue. Running a command in it, or removing
// it, is acting on the machine of the coworker the issue is assigned to, so it also takes the right to
// use that coworker, the same right its chat and its computer ask for.
export async function issueWorkspaceTarget(issueId: string, need: 'read' | 'act', actor?: Actor): Promise<IssueWorkspaceTarget> {
    const access = await assertIssueAccess(issueId, 'use', actor)
    const { data: issue } = await selectMaybeSingle(serviceScope(), 'issues', ['assignee_agent_id'] as const, { id: issueId })
    const agentId = issue?.assignee_agent_id ?? null
    if (need === 'act') {
        if (!agentId) throw new AppError('noCoworkerOnIssue')
        await assertAgentAccess(agentId, 'use', access.actor)
    }
    const conn = await getWorkspaceConnection(access.actor.workspaceId)
    return { conn, issueId, agentId, actor: access.actor, projectId: access.project.id }
}

export type IssueWorkspaceView = { supported: boolean; state: IssueWorkspaceState | null }

export async function readIssueWorkspace(target: IssueWorkspaceTarget): Promise<IssueWorkspaceView> {
    if (!(await engine.supportsIssueWorkspaces(target.conn))) return { supported: false, state: null }
    return { supported: true, state: await engine.getIssueWorkspace(target.conn, target.issueId) }
}

export async function runIssueCommand(target: IssueWorkspaceTarget, command: string): Promise<IssueTerminalResult> {
    return engine.runIssueTerminal(target.conn, target.issueId, command)
}

// Removing a worktree is never done for anyone: only a person asks for it, and the engine refuses
// while it holds work that is not saved unless that person confirmed losing it.
export async function removeWorkspace(target: IssueWorkspaceTarget, force: boolean): Promise<void> {
    const outcome = await engine.removeIssueWorkspace(target.conn, target.issueId, force)
    if (!outcome.removed) throw new AppError('issueWorkspaceDirty', { reason: outcome.reason })
    await recordActivity(
        { workspaceId: target.actor.workspaceId },
        {
            action: 'issue.workspace_removed',
            entityType: 'issue',
            entityId: target.issueId,
            projectId: target.projectId,
            issueId: target.issueId,
            author: target.actor.kind === 'user' ? { kind: 'user', userId: target.actor.userId } : { kind: 'system' },
            metadata: { forced: force },
        },
    )
}
