import { ImeInput } from '@/lib/ime-text-field'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from '@tiptap/react'
import { Copy, Pencil, Unlink } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { addViewportSizeChangeListener } from '@/hooks/viewport-size-change-listener'

export type LinkBubbleState = {
  kind: 'markdown' | 'html-superscript'
  href: string
  left: number
  top: number
  copyEnabled: boolean
  label?: string
  targetRange?: { from: number; to: number }
}

const LINK_BUBBLE_VIEWPORT_MARGIN = 8
const LINK_BUBBLE_MAX_WIDTH = 320
const LINK_BUBBLE_HEIGHT = 40
const LINK_BUBBLE_LAYOUT_ATTRIBUTES = ['aria-hidden', 'class', 'hidden', 'inert', 'style']

function hasRectChanged(initialRect: DOMRect, nextRect: DOMRect): boolean {
  return (
    Math.abs(nextRect.left - initialRect.left) > 0.5 ||
    Math.abs(nextRect.top - initialRect.top) > 0.5 ||
    Math.abs(nextRect.width - initialRect.width) > 0.5 ||
    Math.abs(nextRect.height - initialRect.height) > 0.5
  )
}

function getStableAnchorClassName(anchorElement: HTMLElement): string {
  return [...anchorElement.classList]
    .filter((className) => className !== 'rich-markdown-mod-held')
    .sort()
    .join(' ')
}

function isAnchorVisible(anchorElement: HTMLElement): boolean {
  if (!anchorElement.isConnected || anchorElement.getClientRects().length === 0) {
    return false
  }
  for (let element: HTMLElement | null = anchorElement; element; element = element.parentElement) {
    const style = window.getComputedStyle(element)
    if (
      element.hidden ||
      element.inert ||
      element.getAttribute('aria-hidden') === 'true' ||
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse' ||
      Number.parseFloat(style.opacity) === 0
    ) {
      return false
    }
  }
  return true
}

function clampDocumentBubblePosition(linkBubble: LinkBubbleState): React.CSSProperties {
  // Why: the body portal no longer inherits editor clipping, so keep every
  // action reachable when the selected link sits at a window edge.
  const maxLeft = Math.max(
    LINK_BUBBLE_VIEWPORT_MARGIN,
    window.innerWidth - LINK_BUBBLE_MAX_WIDTH - LINK_BUBBLE_VIEWPORT_MARGIN
  )
  const maxTop = Math.max(
    LINK_BUBBLE_VIEWPORT_MARGIN,
    window.innerHeight - LINK_BUBBLE_HEIGHT - LINK_BUBBLE_VIEWPORT_MARGIN
  )
  return {
    position: 'fixed',
    left: Math.min(Math.max(linkBubble.left, LINK_BUBBLE_VIEWPORT_MARGIN), maxLeft),
    top: Math.min(Math.max(linkBubble.top, LINK_BUBBLE_VIEWPORT_MARGIN), maxTop)
  }
}

export function getLinkBubblePosition(
  editor: Editor,
  rootEl: HTMLElement | null
): { left: number; top: number } | null {
  const { from } = editor.state.selection
  try {
    const coords = editor.view.coordsAtPos(from)
    if (!rootEl) {
      return null
    }
    return {
      left: coords.left,
      top: coords.bottom + 4
    }
  } catch {
    return null
  }
}

export function isLinkEditCancelShortcut(
  event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey'>,
  isMac: boolean
): boolean {
  if (event.key.toLowerCase() !== 'k') {
    return false
  }
  return isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
}

function LinkEditInput({
  initialHref,
  onSave,
  onCancel
}: {
  initialHref: string
  onSave: (href: string) => void
  onCancel: () => void
}): React.JSX.Element {
  const [value, setValue] = useState(initialHref)
  const isMac = navigator.userAgent.includes('Mac')

  const setInputElement = useCallback((input: HTMLInputElement | null) => {
    if (!input) {
      return
    }
    // Why: edit mode should start with the current URL selected, but typing
    // changes must not re-select the field on every value update.
    input.focus()
    input.select()
  }, [])

  return (
    <ImeInput
      ref={setInputElement}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          onSave(value.trim())
        }
        if (e.key === 'Escape') {
          e.preventDefault()
          // Stop the bubble container's Escape handler (which calls onDismiss)
          // from also firing; editing Escape must only cancel the edit.
          e.stopPropagation()
          onCancel()
        }
        // Cmd/Ctrl+K while editing cancels the edit.
        if (isLinkEditCancelShortcut(e, isMac)) {
          e.preventDefault()
          onCancel()
        }
      }}
      placeholder={translate(
        'auto.components.editor.RichMarkdownLinkBubble.7b0b945fdc',
        'Paste or type a link…'
      )}
      className="rich-markdown-link-input"
    />
  )
}

type RichMarkdownLinkBubbleProps = {
  anchorElement: HTMLElement | null
  linkBubble: LinkBubbleState
  isEditing: boolean
  readOnly?: boolean
  onDismiss: () => void
  onSave: (href: string) => void
  onRemove: () => void
  onEditStart: () => void
  onEditCancel: () => void
  onCopy: () => void
  onPointerEnter?: React.PointerEventHandler<HTMLDivElement>
  onPointerLeave?: React.PointerEventHandler<HTMLDivElement>
  ownerId?: string
  portalToDocument?: boolean
}

function selectLinkBubbleUrlText(event: React.MouseEvent<HTMLSpanElement>): void {
  const selection = event.currentTarget.ownerDocument.getSelection()
  if (!selection) {
    return
  }
  event.preventDefault()
  const range = event.currentTarget.ownerDocument.createRange()
  range.selectNodeContents(event.currentTarget)
  selection.removeAllRanges()
  selection.addRange(range)
}

export function RichMarkdownLinkBubble({
  anchorElement,
  linkBubble,
  isEditing,
  readOnly = false,
  onDismiss,
  onSave,
  onRemove,
  onEditStart,
  onEditCancel,
  onCopy,
  onPointerEnter,
  onPointerLeave,
  ownerId,
  portalToDocument = false
}: RichMarkdownLinkBubbleProps): React.JSX.Element {
  const bubbleRef = useRef<HTMLDivElement | null>(null)
  const onDismissRef = useRef(onDismiss)
  onDismissRef.current = onDismiss

  useEffect(() => {
    if (!anchorElement || !isAnchorVisible(anchorElement)) {
      onDismissRef.current()
      return
    }

    const dismiss = (): void => onDismissRef.current()
    const dismissOutside = (event: Event): void => {
      const target = event.target
      if (
        target instanceof Node &&
        !anchorElement.contains(target) &&
        !bubbleRef.current?.contains(target)
      ) {
        dismiss()
      }
    }
    const initialRect = anchorElement.getBoundingClientRect()
    const initialAnchorClassName = getStableAnchorClassName(anchorElement)
    const dismissIfLayoutInvalidated = (mutations: MutationRecord[] = []): void => {
      const anchorStyleChanged = mutations.some(
        (mutation) => mutation.target === anchorElement && mutation.attributeName === 'style'
      )
      if (
        !isAnchorVisible(anchorElement) ||
        hasRectChanged(initialRect, anchorElement.getBoundingClientRect()) ||
        getStableAnchorClassName(anchorElement) !== initialAnchorClassName ||
        anchorStyleChanged
      ) {
        dismiss()
      }
    }
    const resizeObserver = new ResizeObserver(() => {
      dismissIfLayoutInvalidated()
    })
    const intersectionObserver = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting || !isAnchorVisible(anchorElement)) {
        dismiss()
      }
    })
    const mutationObserver = new MutationObserver(dismissIfLayoutInvalidated)
    const dismissOnScroll = (event: Event): void => {
      const target = event.target
      // Why: long URL inputs scroll horizontally to keep the caret visible;
      // only scrolling outside the bubble invalidates its document position.
      if (target instanceof Node && bubbleRef.current?.contains(target)) {
        return
      }
      dismiss()
    }

    resizeObserver.observe(anchorElement)
    intersectionObserver.observe(anchorElement)
    for (
      let element: HTMLElement | null = anchorElement;
      element;
      element = element.parentElement
    ) {
      mutationObserver.observe(element, {
        attributes: true,
        attributeFilter: LINK_BUBBLE_LAYOUT_ATTRIBUTES
      })
    }
    window.addEventListener('pointerdown', dismissOutside, true)
    window.addEventListener('focusin', dismissOutside, true)
    window.addEventListener('scroll', dismissOnScroll, true)
    // Why: a bare resize listener also fires on the main process's reveal reflow, which changes
    // no dimensions — the bubble would dismiss on every window restore.
    const removeViewportListener = addViewportSizeChangeListener(dismiss)
    return () => {
      resizeObserver.disconnect()
      intersectionObserver.disconnect()
      mutationObserver.disconnect()
      window.removeEventListener('pointerdown', dismissOutside, true)
      window.removeEventListener('focusin', dismissOutside, true)
      window.removeEventListener('scroll', dismissOnScroll, true)
      removeViewportListener()
    }
  }, [anchorElement])

  const anchorRect = anchorElement?.getBoundingClientRect()
  const positionStyle: React.CSSProperties = portalToDocument
    ? clampDocumentBubblePosition(linkBubble)
    : {
        position: 'absolute',
        left: linkBubble.left - (anchorRect?.left ?? 0),
        top: linkBubble.top - (anchorRect?.top ?? 0)
      }

  const bubble = (
    <div
      ref={bubbleRef}
      className="rich-markdown-link-bubble"
      data-rich-markdown-link-bubble=""
      data-rich-markdown-link-bubble-owner={ownerId}
      style={positionStyle}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onMouseDown={(e) => {
        // Keep button clicks from blurring the editor while allowing inputs and URL text selection.
        if (
          !(e.target instanceof HTMLInputElement) &&
          !(e.target instanceof Element && e.target.closest('[data-rich-markdown-link-url]'))
        ) {
          e.preventDefault()
        }
      }}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Escape') {
          event.preventDefault()
          onDismiss()
          anchorElement?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus()
          return
        }
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
          return
        }
        const buttons = Array.from(
          bubbleRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? []
        )
        const currentIndex = buttons.indexOf(document.activeElement as HTMLButtonElement)
        if (currentIndex === -1 || buttons.length === 0) {
          return
        }
        event.preventDefault()
        const direction = event.key === 'ArrowRight' ? 1 : -1
        buttons[(currentIndex + direction + buttons.length) % buttons.length]?.focus()
      }}
    >
      {isEditing && !readOnly ? (
        <LinkEditInput initialHref={linkBubble.href} onSave={onSave} onCancel={onEditCancel} />
      ) : (
        <>
          <span
            className="rich-markdown-link-url"
            data-rich-markdown-link-url=""
            tabIndex={-1}
            title={linkBubble.href}
            onDoubleClick={selectLinkBubbleUrlText}
          >
            {linkBubble.href}
          </span>
          <LinkBubbleAction
            label={translate('auto.components.editor.RichMarkdownLinkBubble.copyLink', 'Copy link')}
            disabled={!linkBubble.copyEnabled}
            onClick={onCopy}
          >
            <Copy size={14} />
          </LinkBubbleAction>
          {linkBubble.kind === 'markdown' && !readOnly ? (
            <>
              <LinkBubbleAction
                label={translate(
                  'auto.components.editor.RichMarkdownLinkBubble.cdfe166f6f',
                  'Edit link'
                )}
                onClick={onEditStart}
              >
                <Pencil size={14} />
              </LinkBubbleAction>
              <LinkBubbleAction
                label={translate(
                  'auto.components.editor.RichMarkdownLinkBubble.1c99b726e0',
                  'Remove link'
                )}
                onClick={onRemove}
              >
                <Unlink size={14} />
              </LinkBubbleAction>
            </>
          ) : null}
        </>
      )}
    </div>
  )

  // Why: editor panes clip overflow at the workbench boundary, so the URL
  // actions must portal to the app layer to remain above the right sidebar.
  return portalToDocument ? createPortal(bubble, document.body) : bubble
}

function LinkBubbleAction({
  children,
  disabled = false,
  label,
  onClick
}: {
  children: React.ReactNode
  disabled?: boolean
  label: string
  onClick: () => void
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="rich-markdown-link-button"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
