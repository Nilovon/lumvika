import { issueDraftSchema, type IssueDraft } from '@lumvika/contracts'
import { modelFor } from '../agents/providers.js'
import { generateStructured } from '../agents/structured.js'
import type { LoadedAgent } from '../agents/types.js'
import { ensureCliAuth } from '../connections/cli-auth.js'
import { extractText, listMessages } from '../db/repos/messages.js'
import { scrubSecrets } from '../lib/scrub-secrets.js'

const DRAFT_TIMEOUT_MS = 120_000
const TRANSCRIPT_MAX_CHARS = 60_000
const MESSAGE_MAX_CHARS = 4_000

// The conversation as the drafting model reads it: who said what, newest last, each turn cut short
// and the whole cut from the start, since the decisions that count are usually the last ones.
export function conversationTranscript(rows: { role: string; contentJson: string; authorName: string | null }[], secrets: readonly string[] = []): string {
    const turns = rows
        .filter(row => row.role === 'user' || row.role === 'assistant')
        .map(row => {
            let content: unknown
            try {
                content = JSON.parse(row.contentJson)
            } catch {
                content = row.contentJson
            }
            const text = extractText(content).trim()
            if (!text) return ''
            const who = row.role === 'user' ? (row.authorName ?? 'User') : 'Coworker'
            return `${who}: ${text.length > MESSAGE_MAX_CHARS ? `${text.slice(0, MESSAGE_MAX_CHARS)} […]` : text}`
        })
        .filter(Boolean)
    let transcript = turns.join('\n\n')
    if (transcript.length > TRANSCRIPT_MAX_CHARS) transcript = `[…]\n${transcript.slice(-TRANSCRIPT_MAX_CHARS)}`
    return scrubSecrets(transcript, secrets)
}

export function issueDraftPrompt(transcript: string, languageHint: string | null): string {
    return [
        'A person discussed a piece of work with a coworker in the conversation below, and wants to continue it as an issue that a coworker will carry out on its own, without the person repeating anything.',
        'Write that issue from the conversation. Use only what was said: never invent a requirement, a name or a number.',
        '- title: what is to be done, as a short imperative phrase (under 80 characters).',
        '- description: Markdown. Start with the goal in one or two sentences. Then a "## Context" section with the requirements, the decisions taken and their reasons, the constraints, the files, links, data and examples named in the conversation, so the issue stands alone. Add a "## Open questions" section only for what the conversation left undecided.',
        '- acceptanceCriteria: 2 to 8 checkable statements of what must be true for the work to count as done (for code: behaviour and the tests that prove it).',
        `Write in ${languageHint ? `the language whose tag is "${languageHint}"` : 'the language of the conversation'}.`,
        '',
        '<conversation>',
        transcript,
        '</conversation>',
    ].join('\n')
}

export async function draftIssueFromSession(agent: LoadedAgent, sessionId: string): Promise<IssueDraft> {
    const rows = await listMessages(agent.id, sessionId)
    const secrets = [...Object.values(agent.env), ...Object.values(agent.resolved.connection?.env ?? {})]
    const transcript = conversationTranscript(rows, secrets)
    if (!transcript) throw new Error('The conversation has nothing to draft an issue from yet.')
    const release = await ensureCliAuth(agent.resolved.provider, agent.resolved.connection)
    const draft = await generateStructured({
        model: modelFor(agent, undefined, undefined, undefined, { sessionId: `${agent.id}:issue-draft` }),
        schema: issueDraftSchema,
        prompt: issueDraftPrompt(transcript, agent.config.language),
        abortSignal: AbortSignal.timeout(DRAFT_TIMEOUT_MS),
    }).finally(release)
    return { title: draft.title, description: scrubSecrets(draft.description, secrets), acceptanceCriteria: draft.acceptanceCriteria.map(line => scrubSecrets(line, secrets)) }
}
