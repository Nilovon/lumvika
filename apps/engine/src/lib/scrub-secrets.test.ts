import { describe, expect, it } from 'vitest'
import { scrubSecrets } from './scrub-secrets.js'

describe('scrubSecrets', () => {
    it('replaces every known secret value, the longest first', () => {
        expect(scrubSecrets('use abcdefgh12 then abcdefgh1234', ['abcdefgh12', 'abcdefgh1234'])).toBe('use *** then ***')
    })

    it('leaves short values alone, they would eat ordinary words', () => {
        expect(scrubSecrets('the key is on', ['on'])).toBe('the key is on')
    })

    it('masks a credential inside a URL and a token typed inline', () => {
        expect(scrubSecrets('git clone https://bob:hunter2pass@github.com/a/b')).toBe('git clone https://***@github.com/a/b')
        expect(scrubSecrets('Authorization: Bearer abcdefghijklmnopqrstuv')).toBe('Authorization: Bearer ***')
        expect(scrubSecrets('api_key=sk-123456789012345')).toBe('api_key=***')
    })
})
