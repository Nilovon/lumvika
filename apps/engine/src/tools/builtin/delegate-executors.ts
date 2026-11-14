import { LUMVIKA_CONNECTION_ID, type DelegateExecutor, type DelegationRule } from '@lumvika/contracts'
import { defaultModelOf, isUsable } from '../../agents/availability.js'
import { listConnections } from '../../connections/registry.js'
import { isPlanLimitLatched } from '../../connections/plan-limits.js'
import type { LoadedConnection } from '../../connections/types.js'
import { isBudgetLatched } from '../../runtime/budget-latch.js'

// Why an executor cannot take a subtask right now, in words the coworker passes on as they are.
export type ExecutorRefusal = { refused: string }

// `connection` is null only on the coworker's own model when it resolved none: the subtask fails
// there the way the coworker's own run would.
export type ResolvedExecutor = { executor: DelegateExecutor; connection: LoadedConnection | null; provider: string; selection: 'explicit' | 'rule' | 'own' }

function blocked(connection: LoadedConnection, model: string): string | null {
    if (!isUsable(connection, model)) return `the connection "${connection.config.name}" cannot run ${model}: it is not signed in, or that model is not one it offers`
    if (connection.id === LUMVIKA_CONNECTION_ID && isBudgetLatched()) return 'the workspace has no Lumvika credit left'
    if (isPlanLimitLatched(connection.id)) return `the subscription behind "${connection.config.name}" reached its usage limit`
    return null
}

const describe = (connection: LoadedConnection, model: string): DelegateExecutor => ({ connectionId: connection.id, name: connection.config.name, provider: connection.config.provider, model })

// The connections a subtask can be handed to: only those configured on this box and signed in.
export async function usableExecutors(): Promise<Array<DelegateExecutor & { models: string[] }>> {
    const all = await listConnections()
    return all.flatMap(connection => {
        const model = defaultModelOf(connection)
        if (blocked(connection, model)) return []
        const models = [...connection.config.models, ...connection.config.extraModels].filter(m => isUsable(connection, m))
        return [{ ...describe(connection, model), models }]
    })
}

function matches(connection: LoadedConnection, wanted: string): boolean {
    const name = wanted.trim().toLowerCase()
    return connection.id === wanted || connection.config.provider === name || connection.config.name.toLowerCase() === name
}

// The executor a subtask runs on. A named one is that one or nothing: never swapped for another
// without a word, the refusal goes back to the coworker. Without a name, the owner's rule picks the
// first usable executor of their list, and with the rule off the subtask stays on the coworker's own
// model, which is what delegating meant before executors existed.
export async function resolveExecutor(requested: { executor?: string; model?: string }, rule: DelegationRule, own: { connection: LoadedConnection | null; provider: string; model: string }): Promise<ResolvedExecutor | ExecutorRefusal> {
    const ownPick: ResolvedExecutor = {
        executor: { connectionId: own.connection?.id ?? '', name: own.connection?.config?.name ?? own.provider, provider: own.provider, model: own.model },
        connection: own.connection,
        provider: own.provider,
        selection: 'own',
    }
    if (!requested.executor && !(rule.autoSelect && rule.executors.length > 0)) return ownPick
    const all = await listConnections()
    if (requested.executor) {
        const found = all.filter(c => matches(c, requested.executor!))
        if (found.length === 0) return { refused: `no executor named "${requested.executor}" is configured on this workspace; call delegate_executors for the ones that are` }
        const reasons: string[] = []
        for (const connection of found) {
            const model = requested.model ?? defaultModelOf(connection)
            const reason = blocked(connection, model)
            if (!reason) return { executor: describe(connection, model), connection, provider: connection.config.provider, selection: 'explicit' }
            reasons.push(reason)
        }
        return { refused: `${reasons.join('; ')}. It was not replaced by another executor: name another one, or tell the person what must be fixed` }
    }
    if (rule.autoSelect) {
        for (const id of rule.executors) {
            const connection = all.find(c => c.id === id)
            if (!connection) continue
            const model = defaultModelOf(connection)
            if (!blocked(connection, model)) return { executor: describe(connection, model), connection, provider: connection.config.provider, selection: 'rule' }
        }
    }
    return ownPick
}
