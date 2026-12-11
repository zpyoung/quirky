import { useEffect, useState } from 'react'
import { KeyRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { BrowserPasskeyFallback } from '../../../../../shared/browser-passkey-request'
import { openPageInSystemBrowser } from '../describe-page/open-page-in-system-browser'

export function BrowserPasskeyFallbackBanner({
  browserPageId,
  worktreeId,
  runtimeEnvironmentId
}: {
  browserPageId: string
  worktreeId: string
  runtimeEnvironmentId?: string | null
}): React.JSX.Element | null {
  const [notice, setNotice] = useState<(BrowserPasskeyFallback & { pageId: string }) | null>(null)
  const [canceling, setCanceling] = useState<string | null>(null)
  useEffect(() => {
    const api = window.api?.browser
    if (!api?.getPasskeyFallback) {
      return
    }
    let generation = 0
    const refresh = (): void => {
      const request = ++generation
      void api
        .getPasskeyFallback(browserPageId)
        .then((current) => {
          if (request === generation) {
            setNotice(current && { ...current, pageId: browserPageId })
          }
        })
        .catch(() => {})
    }
    const unsubscribe = api.onPasskeyFallbackChanged?.((pageId) => {
      if (browserPageId === pageId) {
        refresh()
      }
    })
    refresh()
    return () => {
      generation++
      unsubscribe?.()
    }
  }, [browserPageId])

  if (notice?.pageId !== browserPageId) {
    return null
  }
  const { browserUrl, requestId } = notice
  return (
    <div
      className="flex flex-wrap items-center gap-2 border-b border-status-warning-border bg-status-warning-background px-3 py-1.5 text-xs text-status-warning-foreground"
      role="status"
    >
      <KeyRound className="size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        {translate(
          'browser.passkey.deviceFallback',
          'Use your system browser for a passkey stored on this device.'
        )}
      </span>
      {browserUrl ? (
        <Button
          size="xs"
          variant="outline"
          onClick={() => openPageInSystemBrowser(browserUrl, { worktreeId, runtimeEnvironmentId })}
        >
          {translate('browser.passkey.openBrowser', 'Open in Browser')}
        </Button>
      ) : null}
      <Button
        size="xs"
        variant="ghost"
        disabled={canceling === requestId}
        onClick={() => {
          setCanceling(requestId)
          void window.api.browser
            .cancelPasskeyFallback(browserPageId, requestId)
            .then((canceled) => {
              if (!canceled) {
                setNotice((current) => (current?.requestId === requestId ? null : current))
              }
            })
            .catch(() => {})
            .finally(() => {
              setCanceling((current) => (current === requestId ? null : current))
            })
        }}
      >
        {translate('browser.passkey.cancel', 'Cancel Passkey')}
      </Button>
    </div>
  )
}
