'use client'

import { readIssueWorkspaceAction } from '@/app/api/_actions/issue-workspace.actions'
import { approveIssueAction, requestChangesAction } from '@/app/api/_actions/review.actions'
import { cancelSessionRunsAction } from '@/app/api/_actions/session.actions'
import type { IssueWorkspaceView } from '@/app/api/_services/work/issue-workspace.service'
import { AgentSheetChat } from '@/components/agent/AgentSheetChat'
import { IssueActivity } from '@/components/issues/IssueActivity'
import { IssueComments } from '@/components/issues/IssueComments'
import { IssueDescriptionEditor } from '@/components/issues/IssueDescriptionEditor'
import { IssueRunFailedBanner } from '@/components/issues/IssueRunFailedBanner'
import { IssueStatusBadge } from '@/components/issues/IssueStatusBadge'
import { IssueWorkingBanner, useOpenIssueConversation } from '@/components/issues/IssueWorkingBanner'
import { useIssueDetail } from '@/components/issues/useIssueDetail'
import { useWorkMembers } from '@/components/issues/useWorkMembers'
import { DelegatedTaskList } from '@/components/issues/workspace/DelegatedTaskList'
import { IssueChangesPanel } from '@/components/issues/workspace/IssueChangesPanel'
import { IssueFilesPanel } from '@/components/issues/workspace/IssueFilesPanel'
import { IssuePreviewPanel } from '@/components/issues/workspace/IssuePreviewPanel'
import { IssueTerminalPanel } from '@/components/issues/workspace/IssueTerminalPanel'
import { WorkspacePanelMessage } from '@/components/issues/workspace/WorkspacePanelMessage'
import { ReviewCommentDialog } from '@/components/review/ReviewCommentDialog'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useErrorText } from '@/hooks/useErrorText'
import { AlertTriangleIcon, ArrowLeftIcon, CodeIcon, FolderIcon, MessageSquareIcon, MonitorIcon, RefreshCwIcon, SquareIcon, TerminalIcon, TicketIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { shownRunFailure } from '@/lib/work/run-failure'
import { parseIssueRef, type IssueDetail } from '@lumvika/contracts'
import { useTranslations } from 'next-intl'
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'

type WorkView = 'files' | 'changes' | 'terminal' | 'preview'
type ConversationView = 'progress' | 'run'
type WorkspaceLoad = { status: 'loading' } | { status: 'failed'; message: string } | ({ status: 'ready' } & IssueWorkspaceView)

const POLL_WORKING_MS = 8_000
const POLL_IDLE_MS = 30_000

// One issue as the place its work happens: the conversation and the progress on one side, what the
// work actually produced on the other (files, the git changes, a terminal, the coworker's screen).
// Side by side on a wide screen, one at a time behind tabs on a phone.
export function IssueWorkspaceScreen({ issueRef }: { issueRef: string }) {
    const t = useTranslations('issues.workspace')
    const detail = useIssueDetail(issueRef)
    const [mobilePane, setMobilePane] = useState<'conversation' | 'work'>('conversation')

    if (detail.state.status === 'loading') {
        return (
            <div className="flex flex-col gap-3 p-4" aria-busy="true">
                <Skeleton className="h-4 w-40" />
                <Skeleton className="h-7 w-2/3 max-w-xl" />
                <div className="mt-2 grid gap-4 lg:grid-cols-2">
                    <Skeleton className="h-80 w-full" />
                    <Skeleton className="h-80 w-full max-lg:hidden" />
                </div>
            </div>
        )
    }
    if (detail.state.status === 'missing') {
        return <EmptyState icon={TicketIcon} title={t('notFound')} description={detail.state.message} className="py-24" />
    }

    const issue = detail.state.issue
    return (
        <div className="flex h-full min-h-0 flex-col">
            <WorkspaceHeader issue={issue} />
            <div className="shrink-0 border-b border-border px-3 py-2 lg:hidden">
                <Tabs value={mobilePane} onValueChange={value => setMobilePane(value as 'conversation' | 'work')}>
                    <TabsList className="w-full">
                        <TabsTrigger value="conversation" className="flex-1">
                            {t('panes.conversation')}
                        </TabsTrigger>
                        <TabsTrigger value="work" className="flex-1">
                            {t('panes.work')}
                        </TabsTrigger>
                    </TabsList>
                </Tabs>
            </div>
            <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
                <div className={cn('min-h-0 flex-col border-border lg:flex lg:border-r', mobilePane === 'conversation' ? 'flex' : 'hidden')}>
                    <ConversationPane issue={issue} detail={detail} />
                </div>
                <div className={cn('min-h-0 flex-col lg:flex', mobilePane === 'work' ? 'flex' : 'hidden')}>
                    <WorkPane issue={issue} />
                </div>
            </div>
        </div>
    )
}

function WorkspaceHeader({ issue }: { issue: IssueDetail }) {
    const t = useTranslations('issues.workspace')
    const errorText = useErrorText()
    const parsed = parseIssueRef(issue.ref)
    const agentId = issue.assignee?.kind === 'agent' ? issue.assignee.agentId : null
    const openConversation = useOpenIssueConversation()
    const [stopping, setStopping] = useState(false)
    const [approving, setApproving] = useState(false)
    const [askingChanges, setAskingChanges] = useState(false)
    const working = !!issue.checkoutRunId

    const stop = async () => {
        if (!issue.sessionId) return
        setStopping(true)
        const stopped = await cancelSessionRunsAction(issue.sessionId)
        setStopping(false)
        if (stopped) toast.success(t('stopped'))
        else toast.error(t('stopFailed'))
    }

    const approve = async () => {
        setApproving(true)
        const result = await approveIssueAction(issue.id)
        setApproving(false)
        if (!result.ok) toast.error(errorText(result))
        else toast.success(t('approved', { ref: issue.ref }))
    }

    const requestChanges = async (comment: string) => {
        const result = await requestChangesAction(issue.id, comment)
        if (!result.ok) {
            toast.error(errorText(result))
            return false
        }
        toast.success(t('changesRequested', { ref: issue.ref }))
        return true
    }

    return (
        <header className="flex shrink-0 flex-col gap-2 border-b border-border px-4 py-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Button asChild variant="ghost" size="icon-xs" aria-label={t('backToProject')} title={t('backToProject')}>
                    <Link href={parsed ? `/projects/${parsed.projectKey}?issue=${parsed.number}` : '/projects'}>
                        <ArrowLeftIcon />
                    </Link>
                </Button>
                <span className="font-mono text-xs text-muted-foreground">{issue.ref}</span>
                <IssueStatusBadge status={issue.status} />
                <div className="ml-auto flex flex-wrap items-center gap-2 max-sm:w-full">
                    {issue.originSessionId && agentId && (
                        <Button type="button" size="sm" variant="ghost" onClick={() => openConversation(agentId, issue.originSessionId as string)} className="max-sm:flex-1">
                            <MessageSquareIcon />
                            {t('originConversation')}
                        </Button>
                    )}
                    {working && issue.sessionId && (
                        <Button type="button" size="sm" variant="outline" onClick={() => void stop()} loading={stopping} className="max-sm:flex-1">
                            <SquareIcon />
                            {t('stop')}
                        </Button>
                    )}
                    {issue.status === 'in_review' && (
                        <>
                            <Button type="button" size="sm" variant="outline" onClick={() => setAskingChanges(true)} className="max-sm:flex-1">
                                {t('requestChanges')}
                            </Button>
                            <Button type="button" size="sm" onClick={() => void approve()} loading={approving} className="max-sm:flex-1">
                                {t('approve')}
                            </Button>
                        </>
                    )}
                </div>
            </div>
            <h1 className="text-lg font-semibold text-balance break-words">{issue.title}</h1>
            <ReviewCommentDialog mode="requestChanges" issueRef={askingChanges ? issue.ref : null} onOpenChange={open => setAskingChanges(open)} onConfirm={requestChanges} />
        </header>
    )
}

function ConversationPane({ issue, detail }: { issue: IssueDetail; detail: ReturnType<typeof useIssueDetail> }) {
    const t = useTranslations('issues.workspace')
    const tDetail = useTranslations('issues.detail')
    const { meId } = useWorkMembers()
    const [view, setView] = useState<ConversationView>('progress')
    const [thread, setThread] = useState<'comments' | 'activity'>('comments')
    const [retriedRunId, setRetriedRunId] = useState<string | null>(null)
    const [tasks, setTasks] = useState<IssueWorkspaceView['state']>(null)
    const agentId = issue.assignee?.kind === 'agent' ? issue.assignee.agentId : null
    const runFailure = shownRunFailure(issue)

    useEffect(() => {
        let alive = true
        const load = () => readIssueWorkspaceAction(issue.id).then(result => alive && result.ok && setTasks(result.state))
        void load()
        const timer = setInterval(load, issue.checkoutRunId ? POLL_WORKING_MS : POLL_IDLE_MS)
        return () => {
            alive = false
            clearInterval(timer)
        }
    }, [issue.id, issue.checkoutRunId])

    return (
        <div className="flex h-full min-h-0 flex-col">
            <div className="shrink-0 border-b border-border px-3">
                <Tabs value={view} onValueChange={value => setView(value as ConversationView)}>
                    <TabsList className="h-10">
                        <TabsTrigger value="progress">{t('views.progress')}</TabsTrigger>
                        <TabsTrigger value="run">{t('views.run')}</TabsTrigger>
                    </TabsList>
                </Tabs>
            </div>
            {view === 'run' ? (
                issue.sessionId && agentId ? (
                    <div className="flex min-h-0 flex-1 flex-col">
                        <AgentSheetChat uid={`issue-${issue.id}`} active agentId={agentId} sessionId={issue.sessionId} onSessionCreated={() => {}} />
                    </div>
                ) : (
                    <WorkspacePanelMessage title={t('noRunYet')} description={agentId ? t('noRunYetHint') : t('noCoworkerHint')} />
                )
            ) : (
                <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 py-4">
                    {runFailure && runFailure.runId !== retriedRunId ? <IssueRunFailedBanner issue={issue} failure={runFailure} onRetried={() => setRetriedRunId(runFailure.runId)} /> : <IssueWorkingBanner issue={issue} />}
                    {issue.status === 'blocked' && (
                        <Alert variant="danger">
                            <AlertTriangleIcon />
                            <AlertTitle>{tDetail('blockedTitle')}</AlertTitle>
                            <AlertDescription>{issue.blockedReason || tDetail('blockedNoReason')}</AlertDescription>
                        </Alert>
                    )}
                    <IssueDescriptionEditor description={issue.description} onSave={description => detail.update({ description })} />
                    <DelegatedTaskList tasks={tasks?.tasks ?? []} />
                    <section className="flex flex-col gap-3">
                        <Tabs value={thread} onValueChange={value => setThread(value as 'comments' | 'activity')}>
                            <TabsList className="h-9 border-b border-border">
                                <TabsTrigger value="comments">{tDetail('commentsTab', { count: detail.comments?.length ?? 0 })}</TabsTrigger>
                                <TabsTrigger value="activity">{tDetail('activityTab')}</TabsTrigger>
                            </TabsList>
                        </Tabs>
                        {thread === 'comments' ? <IssueComments comments={detail.comments} meId={meId} onAdd={detail.addComment} onEdit={detail.editComment} /> : <IssueActivity events={detail.activity} />}
                    </section>
                </div>
            )}
        </div>
    )
}

function WorkPane({ issue }: { issue: IssueDetail }) {
    const t = useTranslations('issues.workspace')
    const errorText = useErrorText()
    const [load, setLoad] = useState<WorkspaceLoad>({ status: 'loading' })
    const [view, setView] = useState<WorkView>('files')
    const [refreshKey, setRefreshKey] = useState(0)
    const agentId = issue.assignee?.kind === 'agent' ? issue.assignee.agentId : null

    const refresh = useCallback(async () => {
        const result = await readIssueWorkspaceAction(issue.id)
        if (!result.ok) setLoad({ status: 'failed', message: errorText(result) })
        else setLoad({ status: 'ready', supported: result.supported, state: result.state })
    }, [issue.id, errorText])

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void refresh()
        const timer = setInterval(() => void refresh(), issue.checkoutRunId ? POLL_WORKING_MS : POLL_IDLE_MS)
        return () => clearInterval(timer)
    }, [refresh, issue.checkoutRunId, issue.status])

    const state = load.status === 'ready' ? load.state : null
    const git = state?.git ?? null
    const views: { id: WorkView; label: string; icon: typeof FolderIcon }[] = [
        { id: 'files', label: t('views.files'), icon: FolderIcon },
        ...(git ? [{ id: 'changes' as const, label: t('views.changes', { count: git.changes.length }), icon: CodeIcon }] : []),
        { id: 'terminal', label: t('views.terminal'), icon: TerminalIcon },
        { id: 'preview', label: t('views.preview'), icon: MonitorIcon },
    ]
    const shown = views.some(entry => entry.id === view) ? view : 'files'

    const body = () => {
        if (load.status === 'loading') return <WorkspacePanelMessage title={t('loading')} />
        if (load.status === 'failed') return <WorkspacePanelMessage tone="danger" title={t('unreachable')} description={load.message} onRetry={() => void refresh()} />
        if (!load.supported) return <WorkspacePanelMessage title={t('engineTooOld')} description={t('engineTooOldHint')} />
        if (shown === 'preview') return <IssuePreviewPanel agentId={agentId} />
        if (!state) return <WorkspacePanelMessage title={t('notStarted')} description={agentId ? (issue.repository ? t('notStartedGitHint') : t('notStartedHint')) : t('noCoworkerHint')} />
        if (shown === 'changes' && git) return <IssueChangesPanel git={git} />
        if (shown === 'terminal') return <IssueTerminalPanel issueId={issue.id} canRun={!!agentId} onRan={() => void refresh().then(() => setRefreshKey(n => n + 1))} />
        return <IssueFilesPanel issueId={issue.id} refreshKey={refreshKey} />
    }

    return (
        <div className="flex h-full min-h-0 flex-col">
            <div className="flex shrink-0 items-center gap-2 border-b border-border px-3">
                <Tabs value={shown} onValueChange={value => setView(value as WorkView)} className="min-w-0 flex-1 overflow-x-auto">
                    <TabsList className="h-10">
                        {views.map(entry => (
                            <TabsTrigger key={entry.id} value={entry.id} className="gap-1.5" title={entry.label}>
                                <entry.icon className="size-3.5" aria-hidden />
                                <span className="max-sm:sr-only">{entry.label}</span>
                            </TabsTrigger>
                        ))}
                    </TabsList>
                </Tabs>
                <Button type="button" variant="ghost" size="icon-xs" onClick={() => void refresh().then(() => setRefreshKey(n => n + 1))} aria-label={t('refresh')} title={t('refresh')}>
                    <RefreshCwIcon />
                </Button>
            </div>
            {state?.error && (
                <Alert variant="danger" className="m-3 shrink-0">
                    <AlertTriangleIcon />
                    <AlertTitle>{t('repositoryFailed')}</AlertTitle>
                    <AlertDescription className="break-words">{state.error}</AlertDescription>
                </Alert>
            )}
            {git && (
                <p className="shrink-0 truncate border-b border-border px-3 py-1.5 text-xs text-muted-foreground" title={git.repository}>
                    {t('branchLine', { branch: git.branch, repository: git.repository })}
                </p>
            )}
            <div className="min-h-0 flex-1">{body()}</div>
        </div>
    )
}
