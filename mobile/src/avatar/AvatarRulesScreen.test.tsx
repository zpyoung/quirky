import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AvatarRule } from '../../../src/shared/avatar/avatar-types'
import type { RpcClient } from '../transport/rpc-client'
import { AvatarRulesScreen } from './AvatarRulesScreen'

const mocks = vi.hoisted(() => {
  const rules: AvatarRule[] = []
  return { rules }
})

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View'
}))
vi.mock('lucide-react-native', () => ({ ChevronLeft: 'ChevronLeft' }))
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}))
vi.mock('../platform/haptics', () => ({ triggerError: () => {}, triggerSelection: () => {} }))
vi.mock('./use-avatar', () => ({
  readAvatarRules: async () => ({ kind: 'answered', rules: mocks.rules }),
  confirmAvatarRule: vi.fn(),
  removeAvatarRule: vi.fn()
}))

function rule(id: string, text: string, createdAt: number, state: AvatarRule['state']): AvatarRule {
  return {
    id,
    text,
    kind: 'judgment',
    action: null,
    scope: { kind: 'global', id: null },
    coversKinds: ['ask'],
    state,
    createdBy: 'user',
    createdAt,
    confirmedAt: null,
    removedAt: null
  }
}

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

// the mocked react-native renders host components as plain strings
const isText = (node: { type: unknown }): boolean => node.type === 'Text'

describe('AvatarRulesScreen', () => {
  it('lists live rules oldest first, whatever order the host sends them in', async () => {
    mocks.rules = [
      rule('r3', 'Newest', 3, 'proposed'),
      rule('r0', 'Gone', 0, 'removed'),
      rule('r1', 'Oldest', 1, 'active'),
      rule('r2', 'Middle', 2, 'active')
    ]
    // the mocked use-avatar never touches the client, so an empty one stands in
    const client: RpcClient = Object.create(null)
    await act(async () => {
      renderer = create(
        createElement(AvatarRulesScreen, { client, connState: 'connected', onBack: () => {} })
      )
    })

    const texts = renderer!.root
      .findAll((node) => node.props.testID === 'avatar-rule-row')
      .map((row) => row.findAll((node) => isText(node))[0]?.props.children)
    expect(texts).toEqual(['Oldest', 'Middle', 'Newest'])
  })
})
