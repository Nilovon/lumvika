'use client'

import { createIssueFromConversationAction, draftIssueFromConversationAction } from '@/app/api/_actions/issue-workspace.actions'
import { listProjectsAction } from '@/app/api/_actions/projects.actions'
import { AssigneePicker } from '@/components/issues/AssigneePicker'
import { IssueRunsNotice } from '@/components/issues/IssueRunsNotice'
import { issueWorkspaceHref } from '@/components/issues/issue-workspace-href'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { MarkdownTextarea } from '@/components/ui/markdown-textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { useErrorText } from '@/hooks/useErrorText'
import { AlertTriangleIcon } from '@/lib/icons'
import { randomUuid } from '@/lib/random-uuid'
import type { IssueSummary, ProjectSummary, WorkMemberRef } from '@lumvika/contracts'
import { useTranslations } from 'next-intl'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { toast } from 'sonner'

export type ContinueAsIssueDialogProps = {
    sessionId: string
    // The coworker of the conversation: the default assignee, when the person may use it.
    agentId: string
    open: boolean
    onOpenChange: (open: boolean) => void
    onCreated?: (issue: IssueSummary) => void
}

type DraftState = { status: 'loading' } | { status: 'failed'; message: string } | { status: 'ready' }

const MAX_CRITERIA = 20

export function ContinueAsIssueDialog({ open, onOpenChange, ...props }: ContinueAsIssueDialogProps) {
    return <Dialog open={open} onOpenChange={onOpenChange}>{open && <ContinueAsIssueForm {...props} onClose={() => onOpenChange(false)} />}</Dialog>
}

function ContinueAsIssueForm({ sessionId, agentId, onCreated, onClose }: Omit<ContinueAsIssueDialogProps, 'open' | 'onOpenChange'> & { onClose: () => void }) {
    const t = useTranslations('issues.fromConversation')
    const tCommon = useTranslations('common')
    const errorText = useErrorText()
    const router = useRouter()
    // One key per opened draft: whatever happens to the first request, a second submit finds its issue.
    const originKey = useRef(randomUuid()).current
    const [draft, setDraft] = useState<DraftState>({ status: 'loading' })
    const [projects, setProjects] = useState<ProjectSummary[] | null>(null)
    const [projectId, setProjectId] = useState<string>('')
    const [title, setTitle] = useState('')
    const [description, setDescription] = useState('')
    const [criteria, setCriteria] = useState('')
    // The person is talking to this coworker, so they may use it: it carries on the work by default.
    const [assignee, setAssignee] = useState<WorkMemberRef | null>({ kind: 'agent', agentId })
    const [saving, setSaving] = useState(false)
    const [attempt, setAttempt] = useState(0)

    useEffect(() => {
        let cancelled = false
        listProjectsAction().then(result => {
            if (cancelled || !result.ok) return
            setProjects(result.projects.filter(project => project.status !== 'archived' && !project.archivedAt))
        })
        return () => {
            cancelled = true
        }
    }, [])

    useEffect(() => {
        let cancelled = false
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setDraft({ status: 'loading' })
        draftIssueFromConversationAction(sessionId).then(result => {
            if (cancelled) return
            if (!result.ok) {
                setDraft({ status: 'failed', message: errorText(result) })
                return
            }
            setTitle(result.draft.title)
            setDescription(result.draft.description)
            setCriteria(result.draft.acceptanceCriteria.join('\n'))
            setDraft({ status: 'ready' })
        })
        return () => {
            cancelled = true
        }
    }, [sessionId, errorText, attempt])

    const criteriaLines = criteria
        .split('\n')
        .map(line => line.replace(/^\s*(?:[-*]|\d+[.)])?\s*(?:\[[ x]\]\s*)?/i, '').trim())
        .filter(Boolean)
        .slice(0, MAX_CRITERIA)

    const submit = async (event: FormEvent) => {
        event.preventDefault()
        if (!title.trim() || !projectId || saving) return
        setSaving(true)
        const result = await createIssueFromConversationAction({ sessionId, originKey, projectId, title: title.trim(), description, acceptanceCriteria: criteriaLines, assignee })
        setSaving(false)
        if (!result.ok) {
            toast.error(errorText(result))
            return
        }
        onCreated?.(result.issue)
        toast.success(t('created', { ref: result.issue.ref }), { action: { label: t('openWorkspace'), onClick: () => router.push(issueWorkspaceHref(result.issue.ref)) } })
        onClose()
    }

    const loading = draft.status === 'loading'
    const noProject = projects !== null && projects.length === 0

    return (
        <DialogContent className="max-h-[min(92dvh,52rem)] overflow-y-auto sm:max-w-2xl">
            <form onSubmit={submit} className="flex min-w-0 flex-col gap-4">
                <DialogHeader>
                    <DialogTitle>{t('title')}</DialogTitle>
                    <DialogDescription>{t('description')}</DialogDescription>
                </DialogHeader>

                {draft.status === 'failed' && (
                    <Alert variant="danger">
                        <AlertTriangleIcon />
                        <AlertDescription className="flex flex-wrap items-center gap-2">
                            <span className="min-w-0 flex-1">{draft.message}</span>
                            <Button type="button" size="sm" variant="outline" onClick={() => setAttempt(n => n + 1)}>
                                {t('retryDraft')}
                            </Button>
                        </AlertDescription>
                    </Alert>
                )}

                {loading ? (
                    <div className="flex flex-col gap-3" aria-busy="true" aria-label={t('drafting')}>
                        <p className="text-sm text-muted-foreground">{t('drafting')}</p>
                        <Skeleton className="h-9 w-full" />
                        <Skeleton className="h-32 w-full" />
                        <Skeleton className="h-20 w-full" />
                    </div>
                ) : (
                    <>
                        <Input id="conversation-issue-title" label={t('titleLabel')} value={title} onChange={event => setTitle(event.target.value)} maxLength={300} autoComplete="off" />
                        <MarkdownTextarea id="conversation-issue-description" label={t('descriptionLabel')} value={description} onChange={setDescription} dialogTitle={t('descriptionLabel')} rows={8} maxLength={80_000} />
                        <Field label={t('criteriaLabel')} htmlFor="conversation-issue-criteria" helperText={t('criteriaHint')}>
                            <Textarea id="conversation-issue-criteria" value={criteria} onChange={event => setCriteria(event.target.value)} rows={4} />
                        </Field>
                    </>
                )}

                <div className="grid gap-3 sm:grid-cols-2">
                    <Field label={t('projectLabel')} htmlFor="conversation-issue-project">
                        <Select value={projectId} onValueChange={setProjectId} disabled={!projects || noProject}>
                            <SelectTrigger id="conversation-issue-project" className="w-full">
                                <SelectValue placeholder={projects ? t('projectPlaceholder') : t('projectsLoading')} />
                            </SelectTrigger>
                            <SelectContent position="popper">
                                {(projects ?? []).map(project => (
                                    <SelectItem key={project.id} value={project.id}>
                                        <span className="font-mono text-xs text-muted-foreground">{project.key}</span> <span className="truncate">{project.name}</span>
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </Field>
                    <Field label={t('assigneeLabel')} optional htmlFor="conversation-issue-assignee">
                        <AssigneePicker id="conversation-issue-assignee" value={assignee} onChange={setAssignee} />
                    </Field>
                </div>
                {noProject && <p className="-mt-1 text-xs text-muted-foreground">{t('noProject')}</p>}
                {assignee?.kind === 'agent' && <p className="-mt-1 text-xs text-muted-foreground">{t('startsAtOnce')}</p>}
                <IssueRunsNotice coworkerAssigned={assignee?.kind === 'agent'} />

                <DialogFooter className="flex-wrap gap-2">
                    <Button type="button" variant="outline" onClick={onClose} className="max-sm:flex-1">
                        {tCommon('cancel')}
                    </Button>
                    <Button type="submit" disabled={loading || !title.trim() || !projectId} loading={saving} className="max-sm:flex-1">
                        {t('submit')}
                    </Button>
                </DialogFooter>
            </form>
        </DialogContent>
    )
}
