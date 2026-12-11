import { useEffect, useRef, useState } from 'react'
import { SquareArrowOutUpRight } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { openFileInBrowserTab } from '@/lib/file-preview'
import type { DirectiveVisualOwner } from './directive-visual-extension'
import {
  peekCachedDirectiveVisual,
  type DirectiveVisualDocument
} from './directive-visual-read-client'
import { ChatFullSizeButton } from '../full-size/ChatFullSize'
import { DIRECTIVE_VISUAL_RESERVED_HEIGHT, DirectiveVisualFrame } from './DirectiveVisualFrame'
import { useDirectiveVisualDocument } from './use-directive-visual-document'

const NEAR_VIEWPORT_MARGIN = '128px'

export function DirectiveVisualUnavailable(): React.JSX.Element {
  return (
    <p className="my-2 text-xs text-chat-foreground-faint">
      {translate('components.native-chat.visualUnavailable', 'Visualization unavailable')}
    </p>
  )
}

/** Opens the visual like any HTML file of the chat's workspace: rendered, its source a click away. */
function openVisualFile(worktreeId: string, path: string): void {
  const plan = openFileInBrowserTab({ filePath: path, worktreeId })
  if (plan.status === 'unsupported') {
    toast.error(plan.message)
  }
}

/** Becomes true once `ref`'s element comes near the viewport, and stays true. */
function useNearViewport(ref: React.RefObject<Element | null>, initial: boolean): boolean {
  const [near, setNear] = useState(initial)
  useEffect(() => {
    const element = ref.current
    if (!element || near) {
      return
    }
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true)
        }
      },
      { rootMargin: NEAR_VIEWPORT_MARGIN }
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [near, ref])
  return near
}

/** The same visual document in its own sandboxed frame, for the full-size view. */
function DirectiveVisualFullSize({
  document,
  title
}: {
  document: DirectiveVisualDocument
  title: string
}): React.JSX.Element {
  const boxRef = useRef<HTMLDivElement | null>(null)
  const [retired, setRetired] = useState(false)
  return (
    <div ref={boxRef} className="p-3">
      {retired ? (
        <DirectiveVisualUnavailable />
      ) : (
        <DirectiveVisualFrame
          document={document}
          title={title}
          themeScope={boxRef}
          onRetired={() => setRetired(true)}
        />
      )}
    </div>
  )
}

/**
 * A visual inside an assistant reply. Its frame mounts once the reply scrolls near it and stays
 * mounted, so what the reader did in it survives scrolling away and back.
 */
export function DirectiveVisual({
  owner,
  file,
  title
}: {
  owner: DirectiveVisualOwner
  file: string
  title: string | null
}): React.JSX.Element {
  const boxRef = useRef<HTMLDivElement | null>(null)
  const identity = { target: owner.target, sessionId: owner.sessionId, file }
  const near = useNearViewport(boxRef, peekCachedDirectiveVisual(identity) !== null)
  const [retired, setRetired] = useState(false)
  const state = useDirectiveVisualDocument(identity, near)

  if (retired || state.status === 'unavailable') {
    return <DirectiveVisualUnavailable />
  }
  const label = title ?? file
  const openLabel = translate('components.native-chat.visualOpenInNewTab', 'Open in new tab')
  const { worktreeId } = owner

  return (
    <div ref={boxRef} className="group/visual my-3">
      {state.status === 'ready' && near ? (
        <>
          {/* above the frame, not over it: the page owns every pixel of its box */}
          <div className="flex items-center justify-end gap-1 pb-1 transition-opacity can-hover:opacity-0 group-hover/visual:opacity-100 focus-within:opacity-100">
            <ChatFullSizeButton title={label}>
              {() => <DirectiveVisualFullSize document={state.document} title={label} />}
            </ChatFullSizeButton>
            {worktreeId !== null && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="outline"
                    size="icon-xs"
                    aria-label={openLabel}
                    onClick={() => openVisualFile(worktreeId, state.document.path)}
                  >
                    <SquareArrowOutUpRight />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {openLabel}
                </TooltipContent>
              </Tooltip>
            )}
          </div>
          <DirectiveVisualFrame
            document={state.document}
            title={label}
            themeScope={boxRef}
            onRetired={() => setRetired(true)}
          />
        </>
      ) : (
        <div
          role="status"
          aria-label={translate('components.native-chat.visualLoading', 'Loading visualization')}
          className="w-full rounded-md bg-muted/30"
          style={{ height: DIRECTIVE_VISUAL_RESERVED_HEIGHT }}
        />
      )}
    </div>
  )
}
