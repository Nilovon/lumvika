'use client'

import { conversationIssueLinksAction } from '@/app/api/_actions/issue-workspace.actions'
import { ContinueAsIssueDialog } from '@/components/issues/ContinueAsIssueDialog'
import { IssueStatusBadge } from '@/components/issues/IssueStatusBadge'
import { issueWorkspaceHref } from '@/components/issues/issue-workspace-href'
import { Button } from '@/components/ui/button'
import { TicketIcon } from '@/lib/icons'
import type { ConversationIssueLink, IssueStatus } from '@lumvika/contracts'
import { useTranslations } from 'next-intl'
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'

// Above a coworker conversation: the issues it is linked to (continued from it, or worked in it),
// and the way to continue it as an issue once something was discussed.
export function ConversationIssueBar({ sessionId, agentId, canContinue }: { sessionId: string; agentId: string; canContinue: boolean }) {
    const t = useTranslations('issues.fromConversation')
    const [links, setLinks] = useState<ConversationIssueLink[]>([])
    const [open, setOpen] = useState(false)

    const load = useCallback(async () => {
        const result = await conversationIssueLinksAction(sessionId)
        if (result.ok) setLinks(result.links)
    }, [sessionId])

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void load()
    }, [load])

    const worksOn = links.find(link => link.relation === 'run')
    if (!canContinue && links.length === 0) return null

    return (
        <div className="mx-3 mt-2 flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2">
            <TicketIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
                {links.length === 0 ? (
                    <span className="text-xs text-muted-foreground">{t('barHint')}</span>
                ) : (
                    links.map(link => (
                        <Link key={`${link.relation}-${link.issueId}`} href={issueWorkspaceHref(link.ref)} className="flex min-w-0 max-w-full items-center gap-1.5 text-xs hover:underline">
                            <span className="shrink-0 text-muted-foreground">{link.relation === 'run' ? t('worksOn') : t('continuedAs')}</span>
                            <span className="shrink-0 font-mono">{link.ref}</span>
                            <span className="truncate">{link.title}</span>
                            <IssueStatusBadge status={link.status as IssueStatus} />
                        </Link>
                    ))
                )}
            </div>
            {canContinue && !worksOn && (
                <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)} className="max-sm:w-full">
                    {t('action')}
                </Button>
            )}
            <ContinueAsIssueDialog sessionId={sessionId} agentId={agentId} open={open} onOpenChange={setOpen} onCreated={() => void load()} />
        </div>
    )
}
