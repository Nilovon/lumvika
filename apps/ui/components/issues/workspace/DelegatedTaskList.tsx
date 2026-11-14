'use client'

import { Badge } from '@lumvika/ui/primitives'
import type { DelegatedTask, DelegatedTaskStatus } from '@lumvika/contracts'
import { shortRelativeTime } from '@lumvika/i18n/format'
import { useLocale, useTranslations } from 'next-intl'

const STATUS_TONE: Record<DelegatedTaskStatus, 'neutral' | 'cyan' | 'green' | 'red' | 'orange'> = { queued: 'neutral', waiting: 'orange', running: 'cyan', done: 'green', error: 'red', stopped: 'neutral' }

// Who carries out which part of the issue: each subtask the coworker handed over, the executor it
// runs on, how it was picked and where it stands.
export function DelegatedTaskList({ tasks }: { tasks: DelegatedTask[] }) {
    const t = useTranslations('issues.workspace.tasks')
    const locale = useLocale()
    if (tasks.length === 0) return null
    const ordered = [...tasks].reverse()
    return (
        <section className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">{t('title', { count: tasks.length })}</h3>
            <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                {ordered.map(task => (
                    <li key={task.id} className="flex flex-col gap-1 px-3 py-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="min-w-0 flex-1 truncate text-sm">{task.title}</span>
                            <Badge size="xs" glow={false} tone={STATUS_TONE[task.status]}>{t(`status.${task.status}`)}</Badge>
                        </div>
                        <p className="text-xs text-muted-foreground">
                            {t('executor', { name: task.executor.name, model: task.executor.model })} · {t(`selection.${task.selection}`)}
                            {task.branch ? ` · ${task.branch}` : ''}
                            {task.startedAt ? ` · ${shortRelativeTime(task.startedAt, locale)}` : ''}
                        </p>
                        {task.error && <p className="text-xs text-destructive">{task.error}</p>}
                        {task.result && task.status === 'done' && (
                            <details className="text-xs">
                                <summary className="cursor-pointer text-muted-foreground">{t('result')}</summary>
                                <pre className="mt-1 max-h-60 overflow-auto rounded bg-muted/50 p-2 whitespace-pre-wrap break-words">{task.result}</pre>
                            </details>
                        )}
                    </li>
                ))}
            </ul>
        </section>
    )
}
