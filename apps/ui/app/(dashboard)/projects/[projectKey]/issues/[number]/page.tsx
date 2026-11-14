import type { Metadata } from 'next'
import { getTranslations } from 'next-intl/server'
import { IssueWorkspaceScreen } from '@/components/issues/workspace/IssueWorkspaceScreen'
import { requirePlatformAccess } from '@/lib/shell/platform-access.server'

export async function generateMetadata({ params }: { params: Promise<{ projectKey: string; number: string }> }): Promise<Metadata> {
    const t = await getTranslations('issues.workspace')
    const { projectKey, number } = await params
    return { title: t('pageTitle', { ref: `${projectKey.toUpperCase()}-${number}` }) }
}

export default async function IssueWorkspacePage({ params }: { params: Promise<{ projectKey: string; number: string }> }) {
    await requirePlatformAccess()
    const { projectKey, number } = await params
    return <IssueWorkspaceScreen issueRef={`${projectKey.toUpperCase()}-${number}`} />
}
