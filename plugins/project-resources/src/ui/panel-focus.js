const ROWS = '[data-start], [data-step]'
const nameOfRow = (node) => node?.dataset.start ?? node?.dataset.step

export const controlIn = (part, name) =>
  [...part.querySelectorAll('[data-control]')].find((node) => node.dataset.control === name)

export const rowIn = (part, name) =>
  [...part.querySelectorAll(ROWS)].find((node) => nameOfRow(node) === name)

/** Someone may be typing in another part of Quirky by the time an answer is here. */
export function focusIfActive(node) {
  if (document.hasFocus()) {
    node?.focus()
  }
}

/** Redraws one part without moving the keyboard focus, the text cursor or a scrolled list. */
export function redraw(part, nodes) {
  const active = part.contains(document.activeElement) ? document.activeElement : null
  const name = active?.dataset.control
  const row = nameOfRow(active?.closest(ROWS))
  const [from, to] = [active?.selectionStart, active?.selectionEnd]
  const scrolled = part.querySelector('.choices')?.scrollTop ?? 0
  part.replaceChildren(...nodes)
  part.querySelector('.choices')?.scrollTo?.(0, scrolled)
  if (!active || !document.hasFocus()) {
    return
  }
  const next =
    (name && controlIn(part, name)) ?? (row && rowIn(part, row)) ?? part.querySelector('h2, h3')
  next?.focus()
  if (typeof from === 'number' && next?.setSelectionRange) {
    next.setSelectionRange(from, to)
  }
}
