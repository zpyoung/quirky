import type { ComponentProps, PointerEvent } from 'react'

export function recordRemoteBrowserInputAnchor(event: PointerEvent<HTMLElement>): void {
  const bounds = event.currentTarget.getBoundingClientRect()
  event.currentTarget.dataset.inputX = String(event.clientX - bounds.left)
  event.currentTarget.dataset.inputY = String(event.clientY - bounds.top)
}

function positionComposition(proxy: HTMLTextAreaElement): void {
  const parent = proxy.parentElement
  if (!parent) {
    return
  }
  const inset = 8
  const x = Number(parent.dataset.inputX ?? parent.clientWidth / 2)
  const y = Number(parent.dataset.inputY ?? parent.clientHeight * 0.75)
  proxy.style.left = `${Math.max(inset, Math.min(x, parent.clientWidth - proxy.offsetWidth - inset))}px`
  proxy.style.top = `${Math.max(inset, Math.min(y + inset, parent.clientHeight - proxy.offsetHeight - inset))}px`
}

export function RemoteBrowserKeyboardProxy({
  onCompositionEnd,
  onCompositionStart,
  onInput,
  ...props
}: ComponentProps<'textarea'>): React.JSX.Element {
  return (
    <textarea
      rows={1}
      autoCapitalize="off"
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      {...props}
      data-browser-keyboard-proxy=""
      className="pointer-events-none absolute left-0 top-0 z-10 size-px resize-none overflow-hidden whitespace-pre border-0 bg-transparent p-0 text-transparent opacity-0 outline-none [field-sizing:content] data-[composing]:size-auto data-[composing]:max-w-full data-[composing]:rounded-md data-[composing]:border data-[composing]:border-border data-[composing]:bg-popover data-[composing]:px-2 data-[composing]:py-1 data-[composing]:text-sm data-[composing]:text-popover-foreground data-[composing]:opacity-100 data-[composing]:shadow-floating"
      onCompositionStart={(event) => {
        event.currentTarget.dataset.composing = ''
        positionComposition(event.currentTarget)
        onCompositionStart?.(event)
      }}
      onCompositionEnd={(event) => {
        delete event.currentTarget.dataset.composing
        onCompositionEnd?.(event)
      }}
      onInput={(event) => {
        if ('composing' in event.currentTarget.dataset) {
          positionComposition(event.currentTarget)
        }
        onInput?.(event)
      }}
    />
  )
}
