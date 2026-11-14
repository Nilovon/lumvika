'use client'

import { DesktopViewer } from '@/components/desktop/DesktopViewer'
import { WorkspacePanelMessage } from '@/components/issues/workspace/WorkspacePanelMessage'
import { Skeleton } from '@/components/ui/skeleton'
import { useAgentScreen } from '@/hooks/useAgentScreen'
import { useTranslations } from 'next-intl'
import { useState } from 'react'

// The screen of the coworker on the issue, where its browser runs: watched, not driven. A machine
// without a screen, or a coworker without a computer, says so instead.
export function IssuePreviewPanel({ agentId }: { agentId: string | null }) {
    const t = useTranslations('issues.workspace.preview')
    if (!agentId) return <WorkspacePanelMessage title={t('noCoworker')} description={t('noCoworkerHint')} />
    return <AgentScreenPreview key={agentId} agentId={agentId} />
}

function AgentScreenPreview({ agentId }: { agentId: string }) {
    const [attempt, setAttempt] = useState(0)
    return <ScreenConnection key={attempt} agentId={agentId} onRetry={() => setAttempt(n => n + 1)} />
}

function ScreenConnection({ agentId, onRetry }: { agentId: string; onRetry: () => void }) {
    const t = useTranslations('issues.workspace.preview')
    const { screen, onDisconnect } = useAgentScreen(agentId)
    if (screen.status === 'loading') return <Skeleton className="m-3 aspect-video w-[calc(100%-1.5rem)]" />
    if (screen.status === 'error') return <WorkspacePanelMessage title={t('unavailable')} description={t('unavailableHint')} onRetry={onRetry} />
    if (screen.status === 'disconnected') return <WorkspacePanelMessage title={t('disconnected')} description={t('disconnectedHint')} onRetry={onRetry} />
    return (
        <div className="flex h-full min-h-0 items-center justify-center bg-muted p-2">
            <DesktopViewer socketUrl={screen.socketUrl} onDisconnect={onDisconnect} viewOnly className="max-h-full w-full" />
        </div>
    )
}
