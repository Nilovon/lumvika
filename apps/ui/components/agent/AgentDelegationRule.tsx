'use client'

import { updateAgentConfigAction } from '@/app/api/_actions/agent.actions'
import { listAiConnectionsAction } from '@/app/api/_actions/workspace-connection.actions'
import { Checkbox } from '@/components/ui/checkbox'
import { PANEL_CARD } from '@/components/ui/panel-row'
import { Switch } from '@/components/ui/switch'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { useErrorText } from '@/hooks/useErrorText'
import type { BoxConnection } from '@/lib/engine/types'
import { cn } from '@/lib/utils'
import type { DelegationRule } from '@lumvika/contracts'
import { useTranslations } from 'next-intl'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'

// The owner's rule for delegated subtasks: off, the coworker runs a subtask on its own model unless it
// names an executor; on, it may pick from the executors checked here, in their order, by itself.
export function AgentDelegationRule({ agentId, rule, canManage, manageReason, onChange }: { agentId: string; rule: DelegationRule; canManage: boolean; manageReason?: string; onChange: (rule: DelegationRule) => void }) {
    const t = useTranslations('agent.agentPanelTools.delegation')
    const errorText = useErrorText()
    const [connections, setConnections] = useState<BoxConnection[] | null>(null)
    const [saving, setSaving] = useState(false)

    useEffect(() => {
        let alive = true
        listAiConnectionsAction().then(list => alive && setConnections(list.connections.filter(connection => connection.connected && !connection.credentialRejected)))
        return () => {
            alive = false
        }
    }, [])

    const save = async (next: DelegationRule) => {
        const previous = rule
        onChange(next)
        setSaving(true)
        const result = await updateAgentConfigAction(agentId, { delegation: next })
        setSaving(false)
        if (!result.success) {
            onChange(previous)
            toast.error(errorText(result))
        }
    }

    const toggleExecutor = (id: string, on: boolean) => {
        const executors = on ? [...rule.executors.filter(other => other !== id), id] : rule.executors.filter(other => other !== id)
        void save({ ...rule, executors })
    }

    return (
        <div className={cn('flex flex-col gap-3 p-3', PANEL_CARD)}>
            <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                    <p className="text-sm font-medium">{t('title')}</p>
                    <p className="text-xs text-muted-foreground">{rule.autoSelect ? t('onHint') : t('offHint')}</p>
                </div>
                <TooltipDisabledReason reason={manageReason} className="shrink-0">
                    <Switch checked={rule.autoSelect} disabled={!canManage || saving} onCheckedChange={value => void save({ ...rule, autoSelect: value })} aria-label={t('title')} />
                </TooltipDisabledReason>
            </div>
            {rule.autoSelect && (
                <div className="flex flex-col gap-1 border-t border-border pt-2">
                    <p className="text-xs text-muted-foreground">{t('executorsHint')}</p>
                    {connections === null && <p className="text-xs text-muted-foreground">{t('loading')}</p>}
                    {connections?.length === 0 && <p className="text-xs text-muted-foreground">{t('noConnections')}</p>}
                    {connections?.map(connection => {
                        const position = rule.executors.indexOf(connection.id)
                        return (
                            <label key={connection.id} className="flex min-h-10 cursor-pointer items-center gap-2 rounded-md px-1 hover:bg-accent/40">
                                <Checkbox checked={position >= 0} disabled={!canManage || saving} onCheckedChange={value => toggleExecutor(connection.id, value === true)} />
                                <span className="min-w-0 flex-1 truncate text-sm">{connection.name}</span>
                                <span className="shrink-0 text-xs text-muted-foreground">{position >= 0 ? t('position', { position: position + 1 }) : connection.provider}</span>
                            </label>
                        )
                    })}
                </div>
            )}
        </div>
    )
}
