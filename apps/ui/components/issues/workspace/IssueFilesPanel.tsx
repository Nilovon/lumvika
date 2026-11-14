'use client'

import { listIssueFilesAction, readIssueFileAction } from '@/app/api/_actions/issue-workspace.actions'
import type { FileEntry } from '@/app/api/_actions/file.actions'
import { FilePreview } from '@/components/files/FilePreview'
import { WorkspacePanelMessage } from '@/components/issues/workspace/WorkspacePanelMessage'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useErrorText } from '@/hooks/useErrorText'
import { issueFileRawUrl } from '@/lib/files/raw-url'
import { filePreviewKind } from '@/lib/files/preview'
import { ArrowLeftIcon, DownloadIcon, ExternalLinkIcon, FileIcon, FolderIcon } from '@/lib/icons'
import { formatBytes } from '@lumvika/i18n/format'
import { useLocale, useTranslations } from 'next-intl'
import { useCallback, useEffect, useState } from 'react'

type Listing = { status: 'loading' } | { status: 'failed'; message: string } | { status: 'ready'; entries: FileEntry[] }
type Opened = { path: string; name: string; content: string | null; loading: boolean }

const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name)

// The files of the issue's folder or worktree, to open and download as they are on the machine.
export function IssueFilesPanel({ issueId, refreshKey }: { issueId: string; refreshKey: number }) {
    const t = useTranslations('issues.workspace.files')
    const locale = useLocale()
    const errorText = useErrorText()
    const [dir, setDir] = useState('')
    const [listing, setListing] = useState<Listing>({ status: 'loading' })
    const [opened, setOpened] = useState<Opened | null>(null)

    const load = useCallback(async () => {
        const result = await listIssueFilesAction(issueId, dir)
        if (!result.ok) return setListing({ status: 'failed', message: errorText(result) })
        const entries = [...result.entries].sort((a, b) => (a.type === 'dir') !== (b.type === 'dir') ? (a.type === 'dir' ? -1 : 1) : a.name.localeCompare(b.name))
        setListing({ status: 'ready', entries })
    }, [issueId, dir, errorText])

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void load()
    }, [load, refreshKey])

    const open = async (entry: FileEntry) => {
        if (entry.type === 'dir') {
            setOpened(null)
            setListing({ status: 'loading' })
            return setDir(join(dir, entry.name))
        }
        const path = join(dir, entry.name)
        const textual = filePreviewKind(entry.name) === 'text'
        setOpened({ path, name: entry.name, content: null, loading: textual })
        if (!textual) return
        const result = await readIssueFileAction(issueId, path)
        setOpened(current => (current?.path === path ? { ...current, loading: false, content: result.ok ? result.content : null } : current))
    }

    if (opened) {
        const rawUrl = issueFileRawUrl(issueId, opened.path)
        return (
            <div className="flex h-full min-h-0 flex-col">
                <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
                    <Button type="button" variant="ghost" size="icon-xs" onClick={() => setOpened(null)} aria-label={t('back')}>
                        <ArrowLeftIcon />
                    </Button>
                    <span className="min-w-0 flex-1 truncate font-mono text-xs" title={opened.path}>
                        {opened.path}
                    </span>
                    <Button asChild variant="ghost" size="icon-xs" aria-label={t('openRaw')} title={t('openRaw')}>
                        <a href={rawUrl} target="_blank" rel="noreferrer">
                            <ExternalLinkIcon />
                        </a>
                    </Button>
                    <Button asChild variant="outline" size="xs">
                        <a href={rawUrl} download={opened.name}>
                            <DownloadIcon />
                            {t('download')}
                        </a>
                    </Button>
                </div>
                <div className="min-h-0 flex-1">
                    <FilePreview fileName={opened.name} content={opened.content} rawUrl={rawUrl} loading={opened.loading} />
                </div>
            </div>
        )
    }

    const crumbs = dir ? dir.split('/') : []
    return (
        <div className="flex h-full min-h-0 flex-col">
            <div className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-2 text-xs">
                <button type="button" className="font-medium hover:underline" onClick={() => setDir('')}>
                    {t('root')}
                </button>
                {crumbs.map((crumb, index) => (
                    <span key={index} className="flex min-w-0 items-center gap-1">
                        <span className="text-muted-foreground">/</span>
                        <button type="button" className="truncate hover:underline" onClick={() => setDir(crumbs.slice(0, index + 1).join('/'))}>
                            {crumb}
                        </button>
                    </span>
                ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
                {listing.status === 'loading' && (
                    <div className="flex flex-col gap-2 p-3">
                        {[0, 1, 2, 3].map(i => (
                            <Skeleton key={i} className="h-8 w-full" />
                        ))}
                    </div>
                )}
                {listing.status === 'failed' && <WorkspacePanelMessage tone="danger" title={t('failed')} description={listing.message} onRetry={() => void load()} />}
                {listing.status === 'ready' && listing.entries.length === 0 && <WorkspacePanelMessage title={t('empty')} description={t('emptyHint')} />}
                {listing.status === 'ready' && listing.entries.length > 0 && (
                    <ul className="divide-y divide-border">
                        {listing.entries.map(entry => (
                            <li key={entry.name}>
                                <button type="button" onClick={() => void open(entry)} className="flex w-full min-w-0 items-center gap-2 px-3 py-2.5 text-left text-sm hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none">
                                    {entry.type === 'dir' ? <FolderIcon className="size-4 shrink-0 text-muted-foreground" /> : <FileIcon className="size-4 shrink-0 text-muted-foreground" />}
                                    <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                                    {entry.type !== 'dir' && <span className="shrink-0 text-xs text-muted-foreground">{formatBytes(entry.size, locale)}</span>}
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </div>
    )
}
