import { createElement } from 'react'
import { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'

// The substitution the page bundler makes for itself, made here by name: this suite runs under the
// native resolution, so the sibling has to be named to be the one the banner renders.
vi.mock('./AuthFailedBannerActions', async () => await import('./AuthFailedBannerActions.web'))

import { AuthFailedBanner } from './AuthFailedBanner'

type Presses = { retry: number; repair: number; remove: number }

function render(
  presses: Presses = { retry: 0, repair: 0, remove: 0 },
  canRetry = true
): ReactTestRenderer {
  return mountTree(
    createElement(AuthFailedBanner, {
      canRetry,
      onRetry: () => (presses.retry += 1),
      onRepair: () => (presses.repair += 1),
      onRemove: () => (presses.remove += 1)
    })
  )
}

function pressables(tree: ReactTestRenderer): ReactTestInstance[] {
  return tree.root.findAll((node: ReactTestInstance) => String(node.type) === 'Pressable')
}

function labels(node: ReactTestInstance): string[] {
  return node
    .findAll((child: ReactTestInstance) => String(child.type) === 'Text')
    .map((child) => String(child.props.children))
}

// From the page only re-pair works: retry and removal are unavailable there.
describe('the auth-failed banner on the page', () => {
  it('offers Re-pair alone, and its press reaches the screen', () => {
    const presses: Presses = { retry: 0, repair: 0, remove: 0 }
    const tree = render(presses)
    const controls = pressables(tree)
    expect(controls.map((node) => labels(node)[0])).toEqual(['Re-pair'])
    act(() => {
      for (const node of controls) {
        node.props.onPress()
      }
    })
    expect(presses).toEqual({ retry: 0, repair: 1, remove: 0 })
  })

  it('names the app for reconnect and removal, not for re-pair', () => {
    expect(labels(render().root)).toContain('Reconnect or remove this host from the Quirky app.')
  })

  it('keeps the sentence that says what happened', () => {
    expect(labels(render().root)).toContain(
      'Authentication failed — try reconnecting first; if it keeps failing, re-pair from desktop.'
    )
  })
})
