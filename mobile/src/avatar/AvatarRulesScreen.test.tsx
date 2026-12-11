import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AvatarRule } from '../../../src/shared/avatar/avatar-types'
import type { RpcClient } from '../transport/rpc-client'
import { AvatarRulesScreen } from './AvatarRulesScreen'

const mocks = vi.hoisted(() => {
  const rules: AvatarRule[] = []
  return { rules, confirm: vi.fn(async () => ({ kind: 'done' })) }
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
  confirmAvatarRule: mocks.confirm,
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

  it('shows an approval rule’s pattern and a script pin, and a removal rule’s condition and limit', async () => {
    const action = (spec: NonNullable<AvatarRule['action']>, id: string): AvatarRule => ({
      ...rule(id, `Rule ${id}`, Number(id.slice(1)), 'active'),
      kind: 'action',
      coversKinds: null,
      action: spec
    })
    mocks.rules = [
      action(
        {
          verb: 'approval.respond',
          effect: 'allowFloor',
          pattern: { kind: 'command', value: 'pnpm run lint', scriptDigest: 'sha256:abc' }
        },
        'r1'
      ),
      action(
        {
          verb: 'approval.respond',
          effect: 'allowFloor',
          pattern: { kind: 'tool', value: 'Read' }
        },
        'r2'
      ),
      action({ verb: 'worktree.rm', effect: 'allowFloor', condition: 'merged' }, 'r3'),
      action({ verb: 'automation.remove', effect: 'allowFloor', condition: 'finished' }, 'r4'),
      action({ verb: 'worktree.rm', effect: 'addIrreversible' }, 'r5')
    ]
    const client: RpcClient = Object.create(null)
    await act(async () => {
      renderer = create(
        createElement(AvatarRulesScreen, { client, connState: 'connected', onBack: () => {} })
      )
    })

    const details = renderer!.root
      .findAll((node) => node.props.testID === 'avatar-rule-row')
      .map((row) =>
        row
          .findAll((node) => node.props.testID === 'avatar-rule-detail')
          .map((n) => n.props.children)
      )
    expect(details).toEqual([
      ['Command: pnpm run lint', 'Holds if the script changes'],
      ['Tool: Read'],
      ['Applies only merged worktrees', 'Never removes unmerged work'],
      ['Applies only finished targets'],
      ['Never removes unmerged work']
    ])
  })

  it('shows no action details on a judgment rule', async () => {
    mocks.rules = [rule('r1', 'Judge', 1, 'active')]
    const client: RpcClient = Object.create(null)
    await act(async () => {
      renderer = create(
        createElement(AvatarRulesScreen, { client, connState: 'connected', onBack: () => {} })
      )
    })
    expect(renderer!.root.findAll((node) => node.props.testID === 'avatar-rule-detail')).toEqual([])
  })

  it('confirms a judgment rule with the selected coverage only', async () => {
    mocks.rules = [
      {
        ...rule('r1', 'Rerun intermittent failures', 1, 'proposed'),
        coversKinds: ['ask', 'failed']
      }
    ]
    const client: RpcClient = Object.create(null)
    await act(async () => {
      renderer = create(
        createElement(AvatarRulesScreen, { client, connState: 'connected', onBack: () => {} })
      )
    })
    const toggle = renderer?.root
      .findAllByProps({ accessibilityRole: 'checkbox' })
      .find((node) => node.props.accessibilityLabel === 'Failed')
    if (!toggle) {
      throw new Error('Expected a toggle for failed items')
    }
    act(() => toggle.props.onPress())
    const confirm = renderer?.root.findByProps({
      accessibilityLabel: 'Confirm rule: Rerun intermittent failures'
    })
    await act(async () => confirm?.props.onPress())
    expect(mocks.confirm).toHaveBeenCalledWith(client, 'r1', ['ask'])
  })
})
