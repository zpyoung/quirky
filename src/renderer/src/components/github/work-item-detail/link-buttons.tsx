import React, { useEffect, useState } from 'react'
import { Check, Copy, ExternalLink } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useMountedRef } from '@/hooks/useMountedRef'
import { translate } from '@/i18n/i18n'
import type { GitHubWorkItem } from '../../../../../shared/github/work-item-types'

/** Copy-link and open-on-GitHub buttons for a detail header; key it by item to reset "copied". */
export function GitHubLinkButtons({ item }: { item: GitHubWorkItem }): React.JSX.Element {
  const [copiedAt, setCopiedAt] = useState<number | null>(null)
  const mountedRef = useMountedRef()
  useEffect(() => {
    if (copiedAt === null) {
      return
    }
    const timer = window.setTimeout(() => setCopiedAt(null), 1500)
    return () => window.clearTimeout(timer)
  }, [copiedAt])

  const copyLink = async (): Promise<void> => {
    try {
      // Why: Electron clipboard IPC works even when browser clipboard APIs lose focus/activation in nested overlays.
      await window.api.ui.writeClipboardText(item.url)
      if (!mountedRef.current) {
        return
      }
      setCopiedAt(Date.now())
      toast.success(translate('auto.components.PullRequestPage.992e799227', 'GitHub link copied'))
    } catch {
      toast.error(
        translate('auto.components.PullRequestPage.e0b15c793f', 'Failed to copy GitHub link')
      )
    }
  }
  const copyLabel = translate('auto.components.PullRequestPage.347034903a', 'Copy GitHub link')
  const openLabel = translate('auto.components.PullRequestPage.8ecda455a0', 'Open on GitHub')
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => void copyLink()}
            aria-label={copyLabel}
          >
            {copiedAt !== null ? (
              <Check className="size-4 text-status-success-foreground" />
            ) : (
              <Copy className="size-4" />
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {copiedAt !== null
            ? translate('auto.components.PullRequestPage.3b6886b2ee', 'Copied')
            : copyLabel}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => window.api.shell.openUrl(item.url)}
            aria-label={openLabel}
          >
            <ExternalLink className="size-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {openLabel}
        </TooltipContent>
      </Tooltip>
    </>
  )
}
