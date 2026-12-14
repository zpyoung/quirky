import type { MercuryMigrationStatus } from '../../src/shared/mercury-migration'
import type { RpcClient } from '../src/transport/rpc-client'
import type { RpcResponse } from '../src/transport/types'

const PROFILE = {
  avatar: 'a0a0a0a0a0a0a0a0a0a0a0a0',
  planner: 'b1b1b1b1b1b1b1b1b1b1b1b1',
  helper: 'c2c2c2c2c2c2c2c2c2c2c2c2'
} as const

function slot(
  profileKey: string,
  label: string,
  engine: 'claude' | 'mercury',
  change: Partial<MercuryMigrationStatus['slots'][number]> = {}
): MercuryMigrationStatus['slots'][number] {
  return {
    profileKey,
    role: label === 'Avatar' ? 'avatar' : 'bot',
    botId: label === 'Avatar' ? null : label.toLowerCase(),
    label,
    engine,
    block: null,
    spendBlock: null,
    unattendedReady: false,
    conversationsKept: 1,
    ...change
  }
}

/** A host in the preview that you haven't decided on: one profile ready, one without a key and
 *  one whose spending limit is used up. Keeping Claude records that you declined. */
function previewHost(): MercuryMigrationStatus {
  return {
    stage: 'preview',
    previewEnrolled: true,
    decision: 'undecided',
    decidedAt: null,
    offer: true,
    defaultEngine: 'claude',
    blockers: [],
    slots: [
      slot(PROFILE.avatar, 'Avatar', 'claude'),
      slot(PROFILE.planner, 'Planner', 'claude', { block: 'credential-missing' }),
      slot(PROFILE.helper, 'Helper', 'claude', {
        spendBlock: { reason: 'spend-limit-reached', retryAt: 1_800_000_000_000 }
      })
    ],
    lastRun: null
  }
}

/** A host whose migration stopped partway: the Avatar moved, the bot didn't yet. */
function interruptedHost(): MercuryMigrationStatus {
  return {
    stage: 'default',
    previewEnrolled: false,
    decision: 'migrated',
    decidedAt: 1,
    offer: false,
    defaultEngine: 'mercury',
    blockers: ['run-interrupted'],
    slots: [slot(PROFILE.avatar, 'Avatar', 'mercury'), slot(PROFILE.planner, 'Planner', 'claude')],
    lastRun: {
      correlationId: '7f3a9c21-0000-4000-8000-000000000001',
      direction: 'to-mercury',
      phase: 'interrupted',
      startedAt: 1,
      finishedAt: null,
      slots: [
        {
          profileKey: PROFILE.avatar,
          role: 'avatar',
          botId: null,
          from: 'claude',
          to: 'mercury',
          result: 'moved',
          block: null,
          ambiguous: null,
          unresolved: null,
          stopConfirmed: null
        },
        {
          profileKey: PROFILE.planner,
          role: 'bot',
          botId: 'planner',
          from: 'claude',
          to: 'mercury',
          result: 'pending',
          block: null,
          ambiguous: null,
          unresolved: null,
          stopConfirmed: null
        }
      ]
    }
  }
}

/** The interrupted host after you moved back: the Avatar left holding two uncertain calls. */
function rolledBack(before: MercuryMigrationStatus): MercuryMigrationStatus {
  return {
    ...before,
    decision: 'rolled-back',
    decidedAt: 2,
    defaultEngine: 'claude',
    blockers: [],
    slots: before.slots.map((entry) => ({ ...entry, engine: 'claude' })),
    lastRun: {
      correlationId: 'c2d4e6f8-0000-4000-8000-000000000002',
      direction: 'to-claude',
      phase: 'done',
      startedAt: 2,
      finishedAt: 3,
      slots: [
        {
          profileKey: PROFILE.avatar,
          role: 'avatar',
          botId: null,
          from: 'mercury',
          to: 'claude',
          result: 'moved',
          block: null,
          ambiguous: 1,
          unresolved: { inFlightCalls: 0, uncertainCalls: 2, heldMicros: 84_000 },
          stopConfirmed: true
        }
      ]
    }
  }
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
}

/**
 * One paired host answering the calls the phone's migration panel makes, from fixed data that
 * holds nothing private. `kind` picks the undecided preview host or the interrupted one. A move
 * back is answered only when the phone asks without stopping running turns.
 */
export function createMercuryMigrationRenderHost(kind: 'preview' | 'interrupted'): RpcClient {
  let status = kind === 'preview' ? previewHost() : interruptedHost()
  const answer = (method: string, params: unknown): unknown => {
    switch (method) {
      case 'mercuryMigration.status':
        return status
      case 'mercuryMigration.decline':
        status = { ...status, decision: 'declined', decidedAt: 2, offer: false }
        return status
      case 'mercuryMigration.rollback':
        if (field(params, 'stopRunning') !== false) {
          return undefined
        }
        status = rolledBack(status)
        return status
      default:
        return undefined
    }
  }
  return {
    sendRequest: async (method: string, params?: unknown): Promise<RpcResponse> => {
      const result = answer(method, params)
      return result === undefined
        ? {
            id: method,
            ok: false,
            error: { code: 'not_found', message: `${method} is not part of this check` }
          }
        : { id: method, ok: true, result }
    },
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
}
