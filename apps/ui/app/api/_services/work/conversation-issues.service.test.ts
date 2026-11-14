import { ACCEPTANCE_CRITERIA_HEADING } from '@lumvika/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { workDatabase, type Row, type Tables } from '@/test/work-fake'

vi.mock('@/lib/db', async importOriginal => ({ ...(await importOriginal<object>()), ...(await import('@/test/work-fake')).workDbHelpers }))
vi.mock('@/app/api/_services/work/issue-effects.service', () => ({ reactToIssueChange: vi.fn() }))
vi.mock('@/app/api/_auth/access', async importOriginal => ({
    ...(await importOriginal<object>()),
    assertSessionInWorkspace: vi.fn(),
    assertAgentAccess: vi.fn(),
}))
vi.mock('@/app/api/_auth/project-access', async importOriginal => ({
    ...(await importOriginal<object>()),
    assertProjectAccess: vi.fn(),
    visibleProjectIds: vi.fn(),
}))
vi.mock('@/app/api/_services/workspace-engine.service', () => ({ getWorkspaceConnection: vi.fn(async () => ({ baseUrl: 'http://engine', apiKey: 'k' })), NoEngineError: class extends Error {} }))
vi.mock('@/lib/engine/client', async importOriginal => ({ ...(await importOriginal<object>()), draftIssueFromSession: vi.fn() }))

const { reactToIssueChange } = await import('@/app/api/_services/work/issue-effects.service')
const { assertSessionInWorkspace, assertAgentAccess } = await import('@/app/api/_auth/access')
const { assertProjectAccess, visibleProjectIds } = await import('@/app/api/_auth/project-access')
const engine = await import('@/lib/engine/client')
const { createIssueFromConversation, conversationIssueLinks, draftIssueFromConversation } = await import('./conversation-issues.service')

const WORKSPACE = 7
const ACTOR = { kind: 'user', userId: 'me', workspaceId: WORKSPACE, role: 'member', boxScope: 'all' } as const
const ME = { kind: 'user', userId: 'me' } as const
const AGENT = 'agent-1'

function setup(tables: Partial<Tables> = {}) {
    const rows: Tables = {
        projects: [
            { id: 'project-1', workspace_id: WORKSPACE, key: 'ENG', archived_at: null, issue_counter: 0, visibility: 'workspace' },
            { id: 'project-2', workspace_id: WORKSPACE, key: 'SEC', archived_at: null, issue_counter: 0, visibility: 'restricted' },
        ],
        workspace_members: [{ user_id: 'me', workspace_id: WORKSPACE }],
        agents: [{ id: AGENT, workspace_id: WORKSPACE }],
        sessions: [{ id: 'session-1', agent_id: AGENT, title: 'CSV export', engine_session_id: 'eng-s1' }],
        activity_events: [],
        issues: [],
        ...tables,
    }
    const db = workDatabase(rows, {
        unique: { issues: (row: Row, existing: Row) => !!row.origin_key && row.origin_key === existing.origin_key && row.workspace_id === existing.workspace_id },
        onInsert: {
            issues: row => {
                const project = rows.projects.find(candidate => candidate.id === row.project_id)!
                project.issue_counter = (project.issue_counter as number) + 1
                Object.assign(row, { number: project.issue_counter, checkout_run_id: null, checked_out_at: null, session_id: null, blocked_reason: null, goal_id: null, due_date: null, updated_at: row.created_at })
            },
        },
    })
    return { db, rows }
}

const input = (overrides: Record<string, unknown> = {}) => ({
    sessionId: 'session-1',
    originKey: 'draft-key-0001',
    projectId: 'project-1',
    title: 'Add a CSV export of invoices',
    description: 'Export the invoices as CSV.\n\n## Context\n- Semicolon separated\n- UTF-8 with BOM for Excel',
    acceptanceCriteria: ['The export has a header row', 'Amounts use a dot as decimal separator'],
    assignee: { kind: 'agent' as const, agentId: AGENT },
    ...overrides,
})

beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(assertSessionInWorkspace).mockResolvedValue({ id: 'session-1', agent_id: AGENT, engine_session_id: 'eng-s1', engine_agent_id: 'eng-a1' })
    vi.mocked(assertProjectAccess).mockResolvedValue({} as never)
    vi.mocked(assertAgentAccess).mockResolvedValue({} as never)
    vi.mocked(visibleProjectIds).mockResolvedValue('all')
})

describe('createIssueFromConversation', () => {
    it('creates the issue with the context and the acceptance criteria, linked to the conversation, ready for the coworker', async () => {
        const { rows } = setup()
        const issue = await createIssueFromConversation(ACTOR, ME, input())
        expect(issue).toMatchObject({ ref: 'ENG-1', status: 'todo', assignee_agent_id: AGENT, origin_session_id: 'session-1' })
        const stored = rows.issues[0]
        expect(stored.description).toContain('UTF-8 with BOM for Excel')
        expect(stored.description).toContain(`${ACCEPTANCE_CRITERIA_HEADING}\n\n- [ ] The export has a header row\n- [ ] Amounts use a dot as decimal separator`)
        expect(stored.origin_key).toBe('draft-key-0001')
        expect(rows.activity_events[0]).toMatchObject({ action: 'issue.created', metadata: expect.objectContaining({ originSessionId: 'session-1' }) })
        expect(reactToIssueChange).toHaveBeenCalledTimes(1)
    })

    it('lands on the same issue when the same draft is sent twice', async () => {
        const { rows } = setup()
        const first = await createIssueFromConversation(ACTOR, ME, input())
        const second = await createIssueFromConversation(ACTOR, ME, input({ title: 'A second click' }))
        expect(second.id).toBe(first.id)
        expect(rows.issues).toHaveLength(1)
        expect(reactToIssueChange).toHaveBeenCalledTimes(1)
    })

    it('leaves an issue with no coworker in the backlog, where nothing starts', async () => {
        setup()
        const issue = await createIssueFromConversation(ACTOR, ME, input({ assignee: null }))
        expect(issue.status).toBe('backlog')
    })

    it('refuses a conversation the person cannot open', async () => {
        const { rows } = setup()
        vi.mocked(assertSessionInWorkspace).mockRejectedValue(new Error('sessionNotFound'))
        await expect(createIssueFromConversation(ACTOR, ME, input())).rejects.toThrow('sessionNotFound')
        expect(rows.issues).toHaveLength(0)
    })

    it('refuses a project the person cannot use', async () => {
        const { rows } = setup()
        vi.mocked(assertProjectAccess).mockRejectedValue(new Error('projectNotFound'))
        await expect(createIssueFromConversation(ACTOR, ME, input({ projectId: 'project-2' }))).rejects.toThrow('projectNotFound')
        expect(rows.issues).toHaveLength(0)
    })

    it('refuses a coworker the person may not use as the assignee', async () => {
        const { rows } = setup()
        vi.mocked(assertAgentAccess).mockRejectedValue(new Error('coworkerNotFound'))
        await expect(createIssueFromConversation(ACTOR, ME, input())).rejects.toThrow('coworkerNotFound')
        expect(rows.issues).toHaveLength(0)
    })
})

describe('conversationIssueLinks', () => {
    it('links a conversation to the issues continued from it and to the one it works on, within the visible projects', async () => {
        setup({
            issues: [
                { id: 'i1', workspace_id: WORKSPACE, project_id: 'project-1', number: 3, title: 'CSV export', status: 'in_progress', origin_session_id: 'session-1', session_id: null, created_at: '2026-11-10T00:00:00.000Z' },
                { id: 'i2', workspace_id: WORKSPACE, project_id: 'project-2', number: 1, title: 'Hidden', status: 'todo', origin_session_id: 'session-1', session_id: null, created_at: '2026-11-11T00:00:00.000Z' },
                { id: 'i3', workspace_id: WORKSPACE, project_id: 'project-1', number: 4, title: 'Run', status: 'in_review', origin_session_id: null, session_id: 'session-1', created_at: '2026-11-12T00:00:00.000Z' },
            ],
        })
        vi.mocked(visibleProjectIds).mockResolvedValue(new Set(['project-1']))
        const links = await conversationIssueLinks(ACTOR, 'session-1')
        expect(links).toEqual([
            { issueId: 'i1', ref: 'ENG-3', title: 'CSV export', status: 'in_progress', relation: 'origin' },
            { issueId: 'i3', ref: 'ENG-4', title: 'Run', status: 'in_review', relation: 'run' },
        ])
    })
})

describe('draftIssueFromConversation', () => {
    it('asks the engine of the conversation for the draft, by its engine ids', async () => {
        setup()
        vi.mocked(engine.draftIssueFromSession).mockResolvedValue({ title: 'CSV', description: 'd', acceptanceCriteria: ['a'] })
        const drafted = await draftIssueFromConversation(ACTOR, 'session-1')
        expect(engine.draftIssueFromSession).toHaveBeenCalledWith({ baseUrl: 'http://engine', apiKey: 'k' }, 'eng-a1', 'eng-s1')
        expect(drafted).toEqual({ draft: { title: 'CSV', description: 'd', acceptanceCriteria: ['a'] }, agentId: AGENT, sessionTitle: 'CSV export' })
    })

    it('says plainly when the engine predates drafting', async () => {
        setup()
        vi.mocked(engine.draftIssueFromSession).mockRejectedValue(new engine.EngineRequestError('no route', 404))
        await expect(draftIssueFromConversation(ACTOR, 'session-1')).rejects.toMatchObject({ code: 'engineTooOldForIssueWorkspaces' })
    })
})

