import { describe, expect, it } from 'vitest'
import { conversationTranscript, issueDraftPrompt } from './issue-draft.js'

const row = (role: string, content: unknown, authorName: string | null = null) => ({ role, contentJson: JSON.stringify(content), authorName })

describe('conversationTranscript', () => {
    it('keeps who said what, in order, without tool turns', () => {
        const text = conversationTranscript([
            row('user', [{ type: 'text', text: 'We need a CSV export of the invoices' }], 'Anna'),
            row('assistant', [{ type: 'text', text: 'Semicolon separated, with a header row?' }]),
            row('tool', [{ type: 'tool-result', output: 'x' }]),
            row('user', [{ type: 'text', text: 'Yes, UTF-8 with BOM for Excel' }], 'Anna'),
        ])
        expect(text).toBe('Anna: We need a CSV export of the invoices\n\nCoworker: Semicolon separated, with a header row?\n\nAnna: Yes, UTF-8 with BOM for Excel')
    })

    it('takes the secrets out of what the drafting model reads', () => {
        expect(conversationTranscript([row('user', [{ type: 'text', text: 'token ghp_abcdefghijklmnop' }])], ['ghp_abcdefghijklmnop'])).not.toContain('ghp_abcdefghijklmnop')
    })

    it('keeps the end of a long conversation, where the decisions are', () => {
        const rows = Array.from({ length: 40 }, (_, i) => row('user', [{ type: 'text', text: `${i} ${'x'.repeat(3000)}` }]))
        const text = conversationTranscript(rows)
        expect(text.startsWith('[…]')).toBe(true)
        expect(text).toContain('User: 39 ')
        expect(text).not.toContain('User: 0 ')
    })
})

describe('issueDraftPrompt', () => {
    it('asks for the context, the decisions and the acceptance criteria from the conversation only', () => {
        const prompt = issueDraftPrompt('Anna: hi', 'de')
        expect(prompt).toContain('never invent a requirement')
        expect(prompt).toContain('acceptanceCriteria')
        expect(prompt).toContain('"de"')
        expect(prompt).toContain('<conversation>\nAnna: hi\n</conversation>')
    })
})
