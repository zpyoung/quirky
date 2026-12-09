import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Puzzle, X } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type {
  BrowserExtensionActionItem,
  BrowserExtensionSurface,
  BrowserExtensionSurfaceKind,
  BrowserExtensionSurfaceReply,
  BrowserExtensionSurfaceRequest
} from '../../../../../shared/browser-extension-surfaces'

type Request = (request: BrowserExtensionSurfaceRequest) => Promise<BrowserExtensionSurfaceReply>

type OpenSurface = BrowserExtensionSurface & { name: string; kind: BrowserExtensionSurfaceKind }

function ExtensionGuest({ surface }: { surface: OpenSurface }): React.JSX.Element {
  const slot = useRef<HTMLDivElement>(null)
  const { url, partition, name } = surface
  useEffect(() => {
    const container = slot.current
    if (!container) {
      return
    }
    const guest = document.createElement('webview')
    guest.setAttribute('partition', partition)
    guest.setAttribute('src', url)
    guest.setAttribute('title', name)
    guest.className = 'flex min-h-0 flex-1'
    container.appendChild(guest)
    return () => guest.remove()
  }, [partition, url, name])
  return <div ref={slot} className="flex min-h-0 flex-1" />
}

export function BrowserExtensionControls({
  browserPageId,
  request,
  sidePanelSlot
}: {
  browserPageId: string
  request: Request
  sidePanelSlot: HTMLElement | null
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<BrowserExtensionActionItem[] | null>(null)
  const [surface, setSurface] = useState<OpenSurface | null>(null)
  const [failed, setFailed] = useState(false)
  const opening = useRef(0)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const closeLabel = translate('settings.browser.extensions.actions.close', 'Close extension')
  const activeToken = surface?.token

  useEffect(
    () =>
      window.api?.browser?.onExtensionSurfaceClosed?.((token) => {
        setSurface((active) => (active?.token === token ? null : active))
      }),
    []
  )

  useEffect(
    () => () => {
      opening.current++
    },
    []
  )

  useEffect(() => {
    if (!activeToken) {
      return
    }
    return () => {
      void request({ kind: 'close', token: activeToken }).catch(() => {})
    }
  }, [activeToken, request])

  useEffect(
    () =>
      window.api?.browser?.onExtensionPopupRequested?.(
        ({ browserPageId: target, name, surface }) => {
          if (target !== browserPageId) {
            return
          }
          const trigger = triggerRef.current
          if (
            !trigger ||
            trigger.closest('[inert]') ||
            !trigger.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
            document.visibilityState !== 'visible'
          ) {
            void request({ kind: 'close', token: surface.token }).catch(() => {})
            return
          }
          opening.current++
          setFailed(false)
          setSurface({ ...surface, name, kind: 'popup' })
          setOpen(true)
        }
      ),
    [browserPageId, request]
  )

  const showingPopup = surface?.kind === 'popup'
  useEffect(() => {
    if (!open || showingPopup) {
      return
    }
    let generation = 0
    function refresh(): void {
      const pending = ++generation
      void request({ kind: 'list', browserPageId }).then(
        (reply) => {
          if (generation === pending) {
            setItems(reply && 'items' in reply ? reply.items : [])
          }
        },
        () => {
          if (generation === pending) {
            setFailed(true)
          }
        }
      )
    }
    const unsubscribe = window.api?.browser?.onExtensionActionsChanged?.((changedPageId) => {
      if (changedPageId === browserPageId) {
        refresh()
      }
    })
    refresh()
    return () => {
      generation++
      unsubscribe?.()
    }
  }, [browserPageId, open, request, showingPopup])

  function onOpenChange(next: boolean): void {
    setOpen(next)
    opening.current++
    if (!next) {
      setSurface((active) => (active?.kind === 'popup' ? null : active))
      return
    }
    setItems(null)
    setFailed(false)
  }

  async function openSurface(
    item: BrowserExtensionActionItem,
    kind: BrowserExtensionSurfaceKind
  ): Promise<void> {
    const generation = ++opening.current
    setFailed(false)
    const reply = await request({
      kind: 'open',
      browserPageId,
      extensionId: item.id,
      surface: kind
    }).catch(() => null)
    if (!reply || !('surface' in reply)) {
      if (opening.current === generation) {
        setFailed(true)
      }
      return
    }
    if (opening.current !== generation) {
      void request({ kind: 'close', token: reply.surface.token }).catch(() => {})
      return
    }
    setSurface({ ...reply.surface, name: kind === 'popup' ? item.title : item.name, kind })
    if (kind === 'sidePanel') {
      setOpen(false)
    }
  }

  const extensionsLabel = translate('settings.browser.extensions.title', 'Extensions')
  const popup = surface?.kind === 'popup' ? surface : null
  const panel = surface?.kind === 'sidePanel' ? surface : null
  return (
    <>
      <Popover open={open} onOpenChange={onOpenChange}>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                ref={triggerRef}
                className="size-7 shrink-0"
                size="icon-sm"
                variant="ghost"
                aria-label={extensionsLabel}
              >
                <Puzzle className="size-4" />
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent>{extensionsLabel}</TooltipContent>
        </Tooltip>
        <PopoverContent align="end" className="pointer-events-auto max-w-[calc(100vw-2rem)] p-2">
          {popup ? (
            <div className="flex h-96 flex-col overflow-hidden">
              <div className="flex items-center justify-between gap-2 border-b pb-1">
                <span className="truncate text-sm">{popup.name}</span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={closeLabel}
                  onClick={() => setSurface(null)}
                >
                  <X />
                </Button>
              </div>
              <ExtensionGuest key={popup.token} surface={popup} />
            </div>
          ) : (
            <div className="scrollbar-sleek max-h-80 space-y-1 overflow-auto">
              {failed ? (
                <p role="alert" className="px-2 py-1 text-xs text-destructive">
                  {translate(
                    'settings.browser.extensions.actions.failed',
                    'Could not open the extension.'
                  )}
                </p>
              ) : null}
              {items?.length === 0 ? (
                <p className="px-2 py-1 text-xs text-muted-foreground">
                  {translate(
                    'settings.browser.extensions.actions.empty',
                    'No extension actions in this browser profile.'
                  )}
                </p>
              ) : null}
              {!items && !failed ? (
                <p className="px-2 py-1 text-xs text-muted-foreground">
                  {translate('settings.browser.extensions.actions.loading', 'Loading extensions…')}
                </p>
              ) : null}
              {items?.map((item) => (
                <div key={item.id} className="space-y-1 border-b px-2 py-1 last:border-0">
                  <p className="truncate text-sm font-medium">{item.title}</p>
                  <div className="flex flex-wrap gap-1">
                    {item.surfaces.includes('popup') ? (
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() => void openSurface(item, 'popup')}
                      >
                        {translate('settings.browser.extensions.actions.popup', 'Open popup')}
                      </Button>
                    ) : null}
                    {sidePanelSlot && item.surfaces.includes('sidePanel') ? (
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() => void openSurface(item, 'sidePanel')}
                      >
                        {translate('settings.browser.extensions.actions.panel', 'Open side panel')}
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </PopoverContent>
      </Popover>
      {panel && sidePanelSlot
        ? createPortal(
            <aside className="pointer-events-auto flex min-h-0 w-80 max-w-1/2 shrink-0 flex-col border-l bg-background">
              <div className="flex items-center justify-between gap-2 border-b p-1.5">
                <span className="truncate text-sm">{panel.name}</span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={closeLabel}
                  onClick={() => setSurface(null)}
                >
                  <X />
                </Button>
              </div>
              <ExtensionGuest key={panel.token} surface={panel} />
            </aside>,
            sidePanelSlot
          )
        : null}
    </>
  )
}
