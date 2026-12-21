import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'

const roots: Root[] = []

export async function renderNode(node: ReactNode): Promise<HTMLDivElement> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => root.render(node))
  return container
}

/** A tree left mounted would still answer the next case's approval request. */
export function unmountRendered(): void {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  document.body.innerHTML = ''
}

export function findButton(label: string): HTMLButtonElement {
  const button = Array.from(document.body.querySelectorAll('button')).find(
    (entry) => entry.textContent === label
  )
  if (!button) {
    throw new Error(`Missing button ${label}`)
  }
  return button
}

export async function clickElement(element: Element): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}
