// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Text } from 'react-native'
import { expect, it, vi } from 'vitest'
import { MobileHostedReviewFiles } from './MobileHostedReviewFiles'

vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('lucide-react-native', () => ({ ChevronRight: () => null, ChevronDown: () => null }))

it('keeps removed files in their selected scope and does not load a diff for a collapsed directory', async () => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const renderDiff = vi.fn(() => <Text>old lines</Text>)
  const files = [
    { path: 'src/app.ts', status: 'modified', additions: 1, deletions: 0, isBinary: false },
    { path: 'src/old.ts', status: 'removed', additions: 0, deletions: 5, isBinary: false }
  ]
  const click = async (label: string) => {
    const node = Array.from(container.querySelectorAll<HTMLElement>('[role="button"]')).find(
      (entry) => (entry.getAttribute('aria-label') ?? entry.textContent) === label
    )
    if (!node) {
      throw new Error(`Missing ${label}`)
    }
    await act(async () => node.click())
  }
  try {
    await act(async () =>
      root.render(<MobileHostedReviewFiles files={files} renderDiff={renderDiff} />)
    )
    await click('Removed')
    expect(container.textContent).not.toContain('app.ts')
    await click('Tree')
    expect(container.textContent).toContain('old.ts')
    await click('src')
    expect(container.textContent).not.toContain('old.ts')
    expect(renderDiff).not.toHaveBeenCalled()
    await click('src')
    await click('src/old.ts')
    expect(container.textContent).toContain('old lines')
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})
