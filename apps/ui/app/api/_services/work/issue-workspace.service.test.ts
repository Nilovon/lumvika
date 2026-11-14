import { beforeEach, describe, expect, it, vi } from 'vitest'

import { workDatabase } from '@/test/work-fake'

vi.mock('@/lib/db', async importOriginal => ({ ...(await importOriginal<object>()), ...(await import('@/test/work-fake')).workDbHelpers }))
vi.mock('@/app/api/_auth/access', async importOriginal => ({ ...(await importOriginal<object>()), assertAgentAccess: vi.fn() }))
vi.mock('@/app/api/_auth/project-access', async importOriginal => ({ ...(await importOriginal<object>()), assertIssueAccess: vi.fn() }))
vi.mock('@/app/api/_services/workspace-engine.service', () => ({ getWorkspaceConnection: vi.fn(async () => ({ baseUrl: 'http://engine', apiKey: 'k' })), NoEngineError: class extends Error {} }))
vi.mock('@/lib/engine/client', async importOriginal => ({ ...(await importOriginal<object>()), removeIssueWorkspace: vi.fn(), runIssueTerminal: vi.fn(), supportsIssueWorkspaces: vi.fn(async () => true), getIssueWorkspace: vi.fn(async () => null) }))

const { assertAgentAccess } = await import('@/app/api/_auth/access')
const { assertIssueAccess } = await import('@/app/api/_auth/project-access')
const engine = await import('@/lib/engine/client')
const { issueWorkspaceTarget, removeWorkspace, readIssueWorkspace } = await import('./issue-workspace.service')

const ACTOR = { kind: 'user', userId: 'me', workspaceId: 7, role: 'member', boxScope: 'all' } as const

function setup(assignee: string | null) {
    const db = workDatabase({ issues: [{ id: 'issue-1', workspace_id: 7, assignee_agent_id: assignee }], activity_events: [] })
    vi.mocked(assertIssueAccess).mockResolvedValue({ actor: ACTOR, access: 'use', issue: { id: 'issue-1', workspace_id: 7, project_id: 'p1', number: 1 }, project: { id: 'p1' } } as never)
    return db
}

beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(assertAgentAccess).mockResolvedValue({} as never)
})

describe('issueWorkspaceTarget', () => {
    it('lets whoever may use the issue read its workspace', async () => {
        setup(null)
        await expect(issueWorkspaceTarget('issue-1', 'read')).resolves.toMatchObject({ issueId: 'issue-1', agentId: null })
        expect(assertAgentAccess).not.toHaveBeenCalled()
    })

    it('asks for the right to use the assigned coworker before running anything on its machine', async () => {
        setup('agent-1')
        await issueWorkspaceTarget('issue-1', 'act')
        expect(assertAgentAccess).toHaveBeenCalledWith('agent-1', 'use', ACTOR)
    })

    it('refuses to act on an issue no coworker is assigned to', async () => {
        setup(null)
        await expect(issueWorkspaceTarget('issue-1', 'act')).rejects.toMatchObject({ code: 'noCoworkerOnIssue' })
    })

    it('refuses someone who cannot use the coworker', async () => {
        setup('agent-1')
        vi.mocked(assertAgentAccess).mockRejectedValue(new Error('coworkerNotFound'))
        await expect(issueWorkspaceTarget('issue-1', 'act')).rejects.toThrow('coworkerNotFound')
    })

    it('refuses someone who cannot see the issue', async () => {
        setup('agent-1')
        vi.mocked(assertIssueAccess).mockRejectedValue(new Error('issueNotFound'))
        await expect(issueWorkspaceTarget('issue-1', 'read')).rejects.toThrow('issueNotFound')
    })
})

describe('removeWorkspace', () => {
    it('passes on the refusal of a worktree holding unsaved work and records nothing', async () => {
        const db = setup('agent-1')
        vi.mocked(engine.removeIssueWorkspace).mockResolvedValue({ removed: false, reason: 'The worktree has uncommitted changes.' })
        const target = await issueWorkspaceTarget('issue-1', 'act')
        await expect(removeWorkspace(target, false)).rejects.toMatchObject({ code: 'issueWorkspaceDirty' })
        expect(db.writes('activity_events')).toHaveLength(0)
    })

    it('records who removed it', async () => {
        const db = setup('agent-1')
        vi.mocked(engine.removeIssueWorkspace).mockResolvedValue({ removed: true })
        await removeWorkspace(await issueWorkspaceTarget('issue-1', 'act'), true)
        expect(engine.removeIssueWorkspace).toHaveBeenCalledWith(expect.anything(), 'issue-1', true)
        expect(db.writes('activity_events')[0].payload).toMatchObject({ action: 'issue.workspace_removed', actor_user_id: 'me', metadata: { forced: true } })
    })
})

describe('readIssueWorkspace', () => {
    it('says when the engine cannot keep issue workspaces', async () => {
        setup('agent-1')
        vi.mocked(engine.supportsIssueWorkspaces).mockResolvedValue(false)
        await expect(readIssueWorkspace(await issueWorkspaceTarget('issue-1', 'read'))).resolves.toEqual({ supported: false, state: null })
    })
})
