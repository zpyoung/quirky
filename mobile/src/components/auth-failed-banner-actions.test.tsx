import { createElement } from 'react'
import { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it } from 'vitest'
import { mountTree } from '../test-support/mounted-react'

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

function labelOf(node: ReactTestInstance): string {
  const [text] = node.findAll((child: ReactTestInstance) => String(child.type) === 'Text')
  return String(text?.props.children)
}

/** The app owns the connection, the keychain and the host list, so all three do something here. */
describe('the auth-failed banner in the app', () => {
  it('offers Retry, Re-pair and Remove', () => {
    const tree = render()
    expect(pressables(tree).map(labelOf)).toEqual(['Retry', 'Re-pair', 'Remove'])
  })

  it('routes each press to the action the screen gave it', () => {
    const presses: Presses = { retry: 0, repair: 0, remove: 0 }
    const tree = render(presses)
    act(() => {
      for (const node of pressables(tree)) {
        node.props.onPress()
      }
    })
    expect(presses).toEqual({ retry: 1, repair: 1, remove: 1 })
  })

  it('drops Retry alone when there is no host to retry against', () => {
    expect(pressables(render(undefined, false)).map(labelOf)).toEqual(['Re-pair', 'Remove'])
  })
})
