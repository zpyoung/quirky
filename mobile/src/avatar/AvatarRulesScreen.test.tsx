import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { AvatarRule } from '../../../src/shared/avatar/avatar-types'
import { mountTreeAsync } from '../test-support/mounted-react'
import type { RpcClient } from '../transport/rpc-client'
import { AvatarRulesScreen } from './AvatarRulesScreen'

const mocks = vi.hoisted(() => {
  const rules: AvatarRule[] = []
  return { rules }
})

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

/** The rendered rule rows for what the host reports. */
async function ruleRows(rules: AvatarRule[]) {
  mocks.rules = rules
  // the mocked use-avatar never touches the client, so an empty one stands in
  const client: RpcClient = Object.create(null)
  const renderer = await mountTreeAsync(
    createElement(AvatarRulesScreen, { client, connState: 'connected', onBack: () => {} })
  )
  return renderer.root.findAll((node) => node.props.testID === 'avatar-rule-row')
}

const details = (row: Awaited<ReturnType<typeof ruleRows>>[number]) =>
  row.findAll((node) => node.props.testID === 'avatar-rule-detail').map((n) => n.props.children)

describe('AvatarRulesScreen', () => {
  it('lists live rules oldest first, whatever order the host sends them in', async () => {
    const rows = await ruleRows([
      rule('r3', 'Newest', 3, 'proposed'),
      rule('r0', 'Gone', 0, 'removed'),
      rule('r1', 'Oldest', 1, 'active'),
      rule('r2', 'Middle', 2, 'active')
    ])

    // the mocked react-native renders host components as plain strings
    const texts = rows.map(
      (row) => row.findAll((node) => String(node.type) === 'Text')[0]?.props.children
    )
    expect(texts).toEqual(['Oldest', 'Middle', 'Newest'])
  })

  it('shows an approval rule’s pattern and a script pin, and a removal rule’s condition and limit', async () => {
    const action = (spec: NonNullable<AvatarRule['action']>, id: string): AvatarRule => ({
      ...rule(id, `Rule ${id}`, Number(id.slice(1)), 'active'),
      kind: 'action',
      coversKinds: null,
      action: spec
    })
    const rows = await ruleRows([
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
    ])

    expect(rows.map(details)).toEqual([
      ['Command: pnpm run lint', 'Holds if the script changes'],
      ['Tool: Read'],
      ['Applies only merged worktrees', 'Never removes unmerged work'],
      ['Applies only finished targets'],
      ['Never removes unmerged work']
    ])
  })

  it('shows the agent-report limit before confirming broad allow rules', async () => {
    const rows = await ruleRows(
      ['agent.launch', 'plugins.runAction'].map((verb, index): AvatarRule => ({
        ...rule(`allow-${index}`, `Allow ${verb}`, index, 'proposed'),
        kind: 'action',
        action: { verb, effect: 'allow' },
        coversKinds: null
      }))
    )
    expect(rows.map(details)).toEqual([
      [
        'After an agent reports back, this rule only covers work in the project it came from. Work in another project still asks you first.'
      ],
      [
        'After an agent reports back, plugin actions still ask you first. This rule applies when you type a request.'
      ]
    ])
  })

  it('shows no action details on a judgment rule', async () => {
    const rows = await ruleRows([rule('r1', 'Judge', 1, 'active')])
    expect(rows.flatMap(details)).toEqual([])
  })
})
