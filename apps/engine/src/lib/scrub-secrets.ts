// Known secret values (an agent's .env, a connection's credentials) taken out of a text that leaves
// the run: a handoff to an executor, a draft, a record the UI shows. A pattern alone misses a real
// token, so the values themselves are replaced; the pattern catches what was typed inline.
const MIN_SECRET_LENGTH = 8
const INLINE_SECRET = /\b(bearer|token|api[_-]?key|secret|password)(\s*[=:]\s*|\s+)(["']?)[A-Za-z0-9._~+/=-]{12,}\3/gi
const URL_CREDENTIAL = /([a-z][a-z0-9+.-]*:\/\/)[^@/\s:]+:[^@/\s]+@/gi

export function scrubSecrets(text: string, secrets: readonly string[] = []): string {
    let out = text
    const values = [...new Set(secrets.filter(value => typeof value === 'string' && value.length >= MIN_SECRET_LENGTH))].sort((a, b) => b.length - a.length)
    for (const value of values) out = out.split(value).join('***')
    return out.replace(URL_CREDENTIAL, '$1***@').replace(INLINE_SECRET, '$1$2$3***$3')
}
