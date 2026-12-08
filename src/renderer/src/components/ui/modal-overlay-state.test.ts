// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { isModalOverlayOpen, subscribeModalOverlay } from './modal-overlay-state'

function addOverlay(slot: string, state = 'open'): HTMLElement {
  const overlay = document.createElement('div')
  overlay.setAttribute('data-slot', slot)
  overlay.setAttribute('data-state', state)
  document.body.appendChild(overlay)
  return overlay
}

afterEach(() => {
  document.body.replaceChildren()
  document.body.removeAttribute('data-modal-overlay-open')
})

describe('modal overlay state', () => {
  it('counts open dialog and sheet backdrops but not closing ones or nested nodes', () => {
    expect(isModalOverlayOpen(document.body)).toBe(false)
    const closing = addOverlay('dialog-overlay', 'closed')
    expect(isModalOverlayOpen(document.body)).toBe(false)
    closing.remove()
    const nested = document.createElement('section')
    document.body.appendChild(nested)
    const inner = document.createElement('div')
    inner.setAttribute('data-slot', 'sheet-overlay')
    nested.appendChild(inner)
    expect(isModalOverlayOpen(document.body)).toBe(false)
    addOverlay('sheet-overlay')
    expect(isModalOverlayOpen(document.body)).toBe(true)
  })

  it('mirrors the open backdrop onto a body attribute and clears it on unsubscribe', async () => {
    const onChange = vi.fn()
    const unsubscribe = subscribeModalOverlay(onChange)
    expect(document.body.hasAttribute('data-modal-overlay-open')).toBe(false)

    const overlay = addOverlay('dialog-overlay')
    await vi.waitFor(() => expect(document.body.hasAttribute('data-modal-overlay-open')).toBe(true))

    overlay.setAttribute('data-state', 'closed')
    await vi.waitFor(() =>
      expect(document.body.hasAttribute('data-modal-overlay-open')).toBe(false)
    )

    unsubscribe()
  })
})
