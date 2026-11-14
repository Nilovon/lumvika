'use server'

import { SYSTEM_AUTHOR, TEXT_FILE_PAGE_CHARS, type ConversationIssueLink, type CreateIssueFromConversationInput, type IssueSummary, type IssueTerminalResult } from '@lumvika/contracts'

import { requireLightSessionActor, type Actor } from '@/app/api/_auth/access'
import { conversationIssueLinks, createIssueFromConversation, draftIssueFromConversation, type ConversationDraft } from '@/app/api/_services/work/conversation-issues.service'
import { issueWorkspaceTarget, readIssueWorkspace, removeWorkspace, runIssueCommand, type IssueWorkspaceView } from '@/app/api/_services/work/issue-workspace.service'
import { toIssueSummary } from '@/app/api/_services/work/mappers'
import * as engine from '@/lib/engine/client'
import { failureOf } from '@/lib/i18n/action-error'
import type { FileEntry } from './file.actions'
import type { ActionResult } from './space.actions'

const authorOf = (actor: Actor) => (actor.kind === 'user' ? { kind: 'user' as const, userId: actor.userId } : SYSTEM_AUTHOR)

export async function draftIssueFromConversationAction(sessionId: string): Promise<ActionResult<ConversationDraft>> {
    try {
        const actor = await requireLightSessionActor()
        return { ok: true, ...(await draftIssueFromConversation(actor, sessionId)) }
    } catch (err) {
        return failureOf(err)
    }
}

export async function createIssueFromConversationAction(input: CreateIssueFromConversationInput): Promise<ActionResult<{ issue: IssueSummary }>> {
    try {
        const actor = await requireLightSessionActor()
        const record = await createIssueFromConversation(actor, authorOf(actor), input)
        return { ok: true, issue: toIssueSummary(record, record.projectKey) }
    } catch (err) {
        return failureOf(err)
    }
}

export async function conversationIssueLinksAction(sessionId: string): Promise<ActionResult<{ links: ConversationIssueLink[] }>> {
    try {
        const actor = await requireLightSessionActor()
        return { ok: true, links: await conversationIssueLinks(actor, sessionId) }
    } catch (err) {
        return failureOf(err)
    }
}

export async function readIssueWorkspaceAction(issueId: string): Promise<ActionResult<IssueWorkspaceView>> {
    try {
        const target = await issueWorkspaceTarget(issueId, 'read')
        return { ok: true, ...(await readIssueWorkspace(target)) }
    } catch (err) {
        return failureOf(err)
    }
}

export async function listIssueFilesAction(issueId: string, relativePath = ''): Promise<ActionResult<{ entries: FileEntry[]; path: string }>> {
    try {
        const target = await issueWorkspaceTarget(issueId, 'read')
        const entries = await engine.listFiles(target.conn, engine.issueFilesBase(issueId), relativePath || '.')
        return { ok: true, path: relativePath, entries: entries.filter(entry => entry.name !== '.git').map(entry => ({ name: entry.name, type: entry.type, size: entry.size, modified: '' })) }
    } catch (err) {
        return failureOf(err)
    }
}

export async function readIssueFileAction(issueId: string, filePath: string): Promise<ActionResult<{ content: string; truncated: boolean }>> {
    try {
        const target = await issueWorkspaceTarget(issueId, 'read')
        const page = await engine.readFileText(target.conn, engine.issueFilesBase(issueId), filePath)
        return { ok: true, content: page.content, truncated: page.truncated ?? page.content.length >= TEXT_FILE_PAGE_CHARS }
    } catch (err) {
        return failureOf(err)
    }
}

export async function runIssueCommandAction(issueId: string, command: string): Promise<ActionResult<{ result: IssueTerminalResult }>> {
    try {
        const target = await issueWorkspaceTarget(issueId, 'act')
        return { ok: true, result: await runIssueCommand(target, command) }
    } catch (err) {
        return failureOf(err)
    }
}

export async function removeIssueWorkspaceAction(issueId: string, force: boolean): Promise<ActionResult<object>> {
    try {
        const target = await issueWorkspaceTarget(issueId, 'act')
        await removeWorkspace(target, force)
        return { ok: true }
    } catch (err) {
        return failureOf(err)
    }
}
