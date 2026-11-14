'use client'

import { WorkspacePanelMessage } from '@/components/issues/workspace/WorkspacePanelMessage'
import { Badge } from '@lumvika/ui/primitives'
import { cn } from '@/lib/utils'
import type { IssueChangeKind, IssueGitState } from '@lumvika/contracts'
import { useTranslations } from 'next-intl'
import { useMemo, useState } from 'react'

type FileDiff = { path: string; lines: string[] }

// `git diff` output split per file, so each one folds on its own.
export function splitDiff(diff: string): FileDiff[] {
    const files: FileDiff[] = []
    for (const line of diff.split('\n')) {
        if (line.startsWith('diff --git ')) {
            const match = / b\/(.+)$/.exec(line)
            files.push({ path: match?.[1] ?? line.slice(11), lines: [] })
            continue
        }
        files.at(-1)?.lines.push(line)
    }
    return files
}

const KIND_TONE: Record<IssueChangeKind, 'green' | 'cyan' | 'red' | 'orange' | 'neutral'> = { added: 'green', modified: 'cyan', deleted: 'red', renamed: 'orange', untracked: 'neutral' }

function lineClass(line: string): string {
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('index ') || line.startsWith('new file') || line.startsWith('deleted file')) return 'text-muted-foreground'
    if (line.startsWith('@@')) return 'bg-muted/60 text-muted-foreground'
    if (line.startsWith('+')) return 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
    if (line.startsWith('-')) return 'bg-red-500/10 text-red-800 dark:text-red-300'
    return ''
}

// The branch of the issue against where it was cut from: what changed, file by file, with the diff.
export function IssueChangesPanel({ git }: { git: IssueGitState }) {
    const t = useTranslations('issues.workspace.changes')
    const tKind = useTranslations('issues.workspace.changeKinds')
    const diffs = useMemo(() => splitDiff(git.diff), [git.diff])
    const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
    const toggle = (path: string) => setCollapsed(current => {
        const next = new Set(current)
        if (next.has(path)) next.delete(path)
        else next.add(path)
        return next
    })

    return (
        <div className="flex h-full min-h-0 flex-col">
            <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-2 text-xs">
                <span className="max-w-full truncate font-mono" title={git.branch}>{git.branch}</span>
                {git.baseBranch && <span className="text-muted-foreground">{t('from', { base: git.baseBranch })}</span>}
                <span className="text-muted-foreground">{t('commits', { count: git.ahead })}</span>
                <span className="text-muted-foreground">{t('files', { count: git.changes.length })}</span>
                {git.dirty && <Badge size="xs" glow={false} tone="orange">{t('uncommitted')}</Badge>}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
                {git.changes.length === 0 ? (
                    <WorkspacePanelMessage title={t('none')} description={t('noneHint')} />
                ) : (
                    <>
                        <ul className="divide-y divide-border border-b border-border">
                            {git.changes.map(change => (
                                <li key={change.path} className="flex min-w-0 items-center gap-2 px-3 py-1.5 text-xs">
                                    <Badge size="xs" glow={false} tone={KIND_TONE[change.kind]}>{tKind(change.kind)}</Badge>
                                    <span className="min-w-0 flex-1 truncate font-mono" title={change.path}>{change.path}</span>
                                </li>
                            ))}
                        </ul>
                        {diffs.map(file => (
                            <section key={file.path} className="border-b border-border">
                                <button type="button" onClick={() => toggle(file.path)} aria-expanded={!collapsed.has(file.path)} className="sticky top-0 z-10 flex w-full min-w-0 items-center gap-2 bg-background px-3 py-1.5 text-left font-mono text-xs hover:bg-muted/60">
                                    <span className="text-muted-foreground">{collapsed.has(file.path) ? '+' : '−'}</span>
                                    <span className="truncate">{file.path}</span>
                                </button>
                                {!collapsed.has(file.path) && (
                                    <pre className="overflow-x-auto text-[11px] leading-5">
                                        {file.lines.map((line, index) => (
                                            <div key={index} className={cn('px-3 whitespace-pre', lineClass(line))}>
                                                {line || ' '}
                                            </div>
                                        ))}
                                    </pre>
                                )}
                            </section>
                        ))}
                        {git.diffTruncated && <p className="px-3 py-2 text-xs text-muted-foreground">{t('truncated')}</p>}
                    </>
                )}
            </div>
        </div>
    )
}
