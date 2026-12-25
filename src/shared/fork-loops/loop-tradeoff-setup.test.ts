import { describe, expect, it } from 'vitest'
import { improveObjective } from './adaptive-loop.test-fixture'
import {
  TRADEOFF_CHECKPOINT_POLICY,
  tradeoffSetupProblem,
  type TradeoffSetup
} from './loop-tradeoff-setup'

const adaptive: TradeoffSetup['config']['adaptive'] = {
  version: 1,
  evidenceScope: 'loop',
  objective: {
    ...improveObjective,
    tradeoffs: {
      metrics: [
        {
          id: 'size',
          command: 'size',
          timeoutSeconds: 60,
          unit: 'KB',
          direction: 'decrease',
          minimumChange: 1
        }
      ]
    }
  }
}
const kept = { ...TRADEOFF_CHECKPOINT_POLICY, outputs: ['report.md'] }

describe('tradeoffSetupProblem', () => {
  it.each<[string, Partial<TradeoffSetup['config']>, 'git' | 'folder', string | null]>([
    ['no checkpoints to compare', { checkpoints: undefined }, 'git', 'needs-checkpoints'],
    ['a Git workspace', {}, 'git', null],
    ['a folder that names no files', {}, 'folder', 'folder-needs-outputs'],
    ['a folder that names its files', { checkpoints: kept }, 'folder', null],
    [
      'protected paths nobody can check',
      { checkpoints: kept, protectedPaths: ['.env'] },
      'folder',
      'folder-protected-paths'
    ],
    [
      'a goal without trade-offs',
      {
        checkpoints: undefined,
        adaptive: { version: 1, evidenceScope: 'loop', objective: improveObjective }
      },
      'folder',
      null
    ]
  ])('answers for %s', (_, config, workspaceKind, expected) => {
    expect(
      tradeoffSetupProblem({
        config: { adaptive, checkpoints: TRADEOFF_CHECKPOINT_POLICY, ...config },
        workspaceKind
      })
    ).toBe(expected)
  })
})
