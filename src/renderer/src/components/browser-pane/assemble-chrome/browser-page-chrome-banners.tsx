import { CircleCheck, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { BrowserGuestGrabBanner } from '../annotate/browser-guest-grab-banner'
import type { BrowserGuestAnnotateTools } from '../annotate/use-browser-guest-annotate-tools'
import type { BrowserResourceNotice } from '../navigate/use-browser-page-resource-notices'

export function CookiesImportedBanner({
  count,
  onReloadPage,
  onDismiss
}: {
  count: number
  onReloadPage: () => void
  onDismiss: () => void
}): React.JSX.Element {
  const message = translate(
    'browser.cookieImport.notice.importedCount',
    'Imported {{countLabel}} cookies',
    {
      count,
      countLabel: count.toLocaleString(),
      defaultValue_one: 'Imported {{countLabel}} cookie'
    }
  )
  return (
    // Why pl-3/pr-2: the check centers on the toolbar's back button, the × on its close button.
    <div className="flex min-h-9 items-center gap-2 border-b border-border/60 bg-background pl-3 pr-2 text-[13px] text-foreground">
      <CircleCheck className="size-4 shrink-0 text-status-success" aria-hidden />
      <span className="min-w-0 flex-1 truncate" title={message}>
        {message}
      </span>
      <Button
        size="xs"
        className="shrink-0"
        onClick={() => {
          onReloadPage()
          onDismiss()
        }}
      >
        {translate('browser.cookieImport.notice.reload', 'Reload')}
      </Button>
      <Button
        size="icon-xs"
        variant="ghost"
        className="shrink-0 text-muted-foreground hover:text-foreground"
        onClick={onDismiss}
        aria-label={translate('auto.components.browser.pane.BrowserPane.2fdca7df09', 'Dismiss')}
      >
        <X className="size-3.5" />
      </Button>
    </div>
  )
}

export function BrowserPageChromeBanners({
  resourceNotice,
  setResourceNotice,
  onReloadPage,
  tools,
  worktreeId
}: {
  resourceNotice: BrowserResourceNotice | null
  setResourceNotice: (notice: string | null) => void
  onReloadPage: () => void
  tools: Pick<BrowserGuestAnnotateTools, 'grab' | 'grabAnnotations' | 'annotationSend'>
  worktreeId: string
}): React.JSX.Element {
  return (
    <>
      {resourceNotice?.kind === 'cookies-imported' ? (
        <CookiesImportedBanner
          count={resourceNotice.count}
          onReloadPage={onReloadPage}
          onDismiss={() => setResourceNotice(null)}
        />
      ) : resourceNotice ? (
        <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-background px-3 py-1.5 text-xs text-muted-foreground">
          <span>{resourceNotice.text}</span>
          <button
            type="button"
            onClick={() => setResourceNotice(null)}
            className="shrink-0 text-muted-foreground/60 hover:text-foreground"
            aria-label={translate('auto.components.browser.pane.BrowserPane.2fdca7df09', 'Dismiss')}
          >
            ✕
          </button>
        </div>
      ) : null}
      <BrowserGuestGrabBanner tools={tools} worktreeId={worktreeId} />
    </>
  )
}
