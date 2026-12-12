import { vi } from 'vitest'
import { z } from 'zod'
import type { InboxItem, InboxItemKind } from '../../shared/avatar/avatar-types'
import { AvatarDatabase } from './avatar-database'
import { REMOTE_HOST, inboxItem } from './avatar-gate.test-fixture'
import type { AvatarItemActionRunner } from './avatar-item-actions'
import { AvatarSettlement } from './avatar-settle'
import { createAvatarStores, type AvatarStores } from './avatar-stores'

type Call = { hostId: string; method: string; params: unknown }

export const OWNER_FENCE = {
  executionHostId: 'local',
  schedulerOwner: 'local_host_service',
  workspaceKey: 'local::w',
  revision: 2
}

export type RecordingRunner = {
  calls: Call[]
  run: AvatarItemActionRunner
  actions: () => string[]
}

/** Answers the reads settlement makes and records every call, reads included. */
function recordingRunner(): RecordingRunner {
  const calls: Call[] = []
  const run: AvatarItemActionRunner = async (hostId, method, params) => {
    calls.push({ hostId, method, params })
    switch (method) {
      case 'ask.snapshot':
        return {
          asks: [
            {
              askId: 'ask_1',
              spec: {
                questions: [
                  {
                    id: 'q',
                    type: 'select',
                    // an ask's options are keyed by value, as ask.snapshot sends them
                    options: [
                      { value: 'keep', label: 'Keep' },
                      { value: 'drop', label: 'Drop' }
                    ]
                  }
                ]
              }
            }
          ]
        }
      case 'ask.answer':
        return { committed: true }
      case 'heimdall:detail':
        return {
          watcher: { ownerFence: OWNER_FENCE },
          ledger: {
            entries: [
              {
                kind: 'escalation',
                escalationId: 'esc_1',
                approvalScope: { actionKind: 'merge', contentIdentity: 'sha', evidenceKey: 'ev' }
              }
            ]
          }
        }
      case 'loops:get':
        return { pauseReason: 'cap-iterations', config: { caps: { maxIterations: 10 } } }
      case 'project.list':
        return { projects: [{ id: 'proj-payments', sourceRepoIds: ['repo-billing'] }] }
      case 'worktree.show': {
        const worktree = z.object({ worktree: z.string() }).parse(params).worktree
        return { worktree: { id: worktree, repoId: worktree.split('::')[0] } }
      }
      default:
        return { ok: true }
    }
  }
  const actions = (): string[] =>
    calls
      .filter(
        (call) =>
          ![
            'ask.snapshot',
            'heimdall:detail',
            'loops:get',
            'project.list',
            'worktree.show'
          ].includes(call.method)
      )
      .map((call) => call.method)
  return { calls, run, actions }
}

export const SETTLED_KINDS: InboxItemKind[] = [
  'ask',
  'heimdall-escalation',
  'loop-cap',
  'loop-paused',
  'failed'
]

export type SettlementHarness = {
  stores: AvatarStores
  runner: RecordingRunner
  releases: { itemIds: string[]; outcome: string }[]
  settlement: AvatarSettlement
  confirmedRule: (coversKinds?: InboxItemKind[]) => string
  settleError: (itemId: string, ruleId: string, answer: object) => Promise<unknown>
  save: (overrides: Partial<InboxItem> & Pick<InboxItem, 'kind' | 'holdKey'>) => InboxItem
}

export function createSettlementHarness(): SettlementHarness {
  const stores = createAvatarStores(new AvatarDatabase(':memory:'))
  const runner = recordingRunner()
  const releases: { itemIds: string[]; outcome: string }[] = []
  const settlement = new AvatarSettlement({
    stores,
    rpc: { call: runner.run, isPairedHost: () => true, pairedHostIds: () => [REMOTE_HOST] },
    hold: {
      release: vi.fn(async (itemIds: string[], outcome: string) => {
        releases.push({ itemIds, outcome })
        return { items: [] }
      })
    }
  })
  return {
    stores,
    runner,
    releases,
    settlement,
    confirmedRule: (coversKinds: InboxItemKind[] = SETTLED_KINDS): string =>
      stores.rules.add(
        {
          text: 'answer routine questions',
          kind: 'judgment',
          action: null,
          scope: { kind: 'global', id: null },
          coversKinds
        },
        'user'
      ).id,
    settleError: async (itemId: string, ruleId: string, answer: object): Promise<unknown> =>
      settlement
        .run('avatar_settle', { itemId, ruleId, answer }, { sessionId: 's', turn: null })
        .catch((caught: unknown) => caught),
    save: (overrides: Partial<InboxItem> & Pick<InboxItem, 'kind' | 'holdKey'>): InboxItem =>
      stores.inbox.save(inboxItem(overrides))
  }
}
