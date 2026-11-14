'use client'

import { runIssueCommandAction } from '@/app/api/_actions/issue-workspace.actions'
import { WorkspacePanelMessage } from '@/components/issues/workspace/WorkspacePanelMessage'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useErrorText } from '@/hooks/useErrorText'
import { cn } from '@/lib/utils'
import type { IssueTerminalResult } from '@lumvika/contracts'
import { formatDuration } from '@lumvika/i18n/format'
import { useLocale, useTranslations } from 'next-intl'
import { useEffect, useRef, useState, type FormEvent } from 'react'

type Entry = { id: number; command: string; result: IssueTerminalResult | null; error: string | null }

// A command line in the issue's working directory: what a coworker's shell_exec sees, under the same
// policy. One command at a time, its output once it ends; nothing keeps running after.
export function IssueTerminalPanel({ issueId, canRun, onRan }: { issueId: string; canRun: boolean; onRan: () => void }) {
    const t = useTranslations('issues.workspace.terminal')
    const locale = useLocale()
    const errorText = useErrorText()
    const [command, setCommand] = useState('')
    const [entries, setEntries] = useState<Entry[]>([])
    const [running, setRunning] = useState(false)
    const endRef = useRef<HTMLDivElement>(null)
    const nextId = useRef(0)

    useEffect(() => {
        endRef.current?.scrollIntoView({ block: 'end' })
    }, [entries])

    if (!canRun) return <WorkspacePanelMessage title={t('unavailable')} description={t('unavailableHint')} />

    const submit = async (event: FormEvent) => {
        event.preventDefault()
        const text = command.trim()
        if (!text || running) return
        const id = nextId.current++
        setEntries(current => [...current, { id, command: text, result: null, error: null }])
        setCommand('')
        setRunning(true)
        const result = await runIssueCommandAction(issueId, text)
        setRunning(false)
        setEntries(current => current.map(entry => (entry.id === id ? { ...entry, result: result.ok ? result.result : null, error: result.ok ? null : errorText(result) } : entry)))
        onRan()
    }

    return (
        <div className="flex h-full min-h-0 flex-col">
            <div className="min-h-0 flex-1 overflow-y-auto bg-muted/30 p-3 font-mono text-xs">
                {entries.length === 0 && <p className="text-muted-foreground">{t('intro')}</p>}
                {entries.map(entry => (
                    <div key={entry.id} className="mb-3">
                        <div className="flex gap-2">
                            <span className="text-muted-foreground">$</span>
                            <span className="break-all">{entry.command}</span>
                        </div>
                        {!entry.result && !entry.error && <p className="text-muted-foreground">{t('running')}</p>}
                        {entry.error && <p className="text-destructive">{entry.error}</p>}
                        {entry.result && (
                            <>
                                {entry.result.stdout && <pre className="break-all whitespace-pre-wrap">{entry.result.stdout}</pre>}
                                {entry.result.stderr && <pre className="break-all whitespace-pre-wrap text-amber-700 dark:text-amber-300">{entry.result.stderr}</pre>}
                                <p className={cn('text-[11px]', entry.result.exitCode === 0 ? 'text-muted-foreground' : 'text-destructive')}>
                                    {entry.result.timedOut ? t('timedOut') : t('exited', { code: entry.result.exitCode ?? '?', duration: formatDuration(entry.result.durationMs, locale) })}
                                </p>
                            </>
                        )}
                    </div>
                ))}
                <div ref={endRef} />
            </div>
            <form onSubmit={submit} className="flex shrink-0 items-center gap-2 border-t border-border p-2">
                <Input aria-label={t('label')} value={command} onChange={event => setCommand(event.target.value)} placeholder={t('placeholder')} className="font-mono text-xs" autoComplete="off" spellCheck={false} />
                <Button type="submit" size="sm" loading={running} disabled={!command.trim()}>
                    {t('run')}
                </Button>
            </form>
        </div>
    )
}
