'use client'

import { Button } from '@/components/ui/button'
import { useTranslations } from 'next-intl'

// What a workspace view says when it has nothing to show: empty, unavailable, failed or cut off.
export function WorkspacePanelMessage({ title, description, tone = 'muted', onRetry }: { title: string; description?: string; tone?: 'muted' | 'danger'; onRetry?: () => void }) {
    const t = useTranslations('issues.workspace')
    return (
        <div className="flex h-full min-h-40 flex-col items-center justify-center gap-2 px-6 py-10 text-center">
            <p className={tone === 'danger' ? 'text-sm font-medium text-destructive' : 'text-sm font-medium'}>{title}</p>
            {description && <p className="max-w-md text-xs text-pretty text-muted-foreground">{description}</p>}
            {onRetry && (
                <Button type="button" size="sm" variant="outline" onClick={onRetry} className="mt-1">
                    {t('retry')}
                </Button>
            )}
        </div>
    )
}
