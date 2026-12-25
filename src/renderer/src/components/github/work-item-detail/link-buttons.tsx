import React, { useEffect, useState } from 'react'
import { Check, Copy, ExternalLink } from 'lucide-react'
import { toast } from 'sonner'
import { HeaderIconButton } from '@/components/header-icon-button'
import { CapturePageButtons } from '@/components/plugin-capture/CaptureButtons'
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
  return (
    <>
      <HeaderIconButton
        label={copyLabel}
        tooltip={
          copiedAt === null
            ? copyLabel
            : translate('auto.components.PullRequestPage.3b6886b2ee', 'Copied')
        }
        onClick={() => void copyLink()}
      >
        {copiedAt === null ? (
          <Copy className="size-4" />
        ) : (
          <Check className="size-4 text-status-success-foreground" />
        )}
      </HeaderIconButton>
      <HeaderIconButton
        label={translate('auto.components.PullRequestPage.8ecda455a0', 'Open on GitHub')}
        onClick={() => window.api.shell.openUrl(item.url)}
      >
        <ExternalLink className="size-4" />
      </HeaderIconButton>
      <CapturePageButtons url={item.url} title={item.title} />
    </>
  )
}
