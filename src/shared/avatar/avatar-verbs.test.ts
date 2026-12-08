import { describe, expect, it } from 'vitest'
import { ALL_RPC_METHODS } from '../../main/runtime/rpc/methods'
import type { AvatarRpcVerb, AvatarVerb } from './avatar-verb-definition'
import { AVATAR_VERBS, findAvatarVerb } from './avatar-verbs'

const CATALOG: readonly AvatarVerb[] = AVATAR_VERBS
const RPC_VERBS = CATALOG.filter((verb): verb is AvatarRpcVerb => verb.binding === 'rpc')
const REGISTERED = new Set<string>(ALL_RPC_METHODS.map((method) => method.name))

// the catalog's "never" list (tech spec, Contracts → Verb catalog)
const NEVER_PREFIXES = [
  'terminal.',
  'browser.',
  'computer.',
  'emulator.',
  'settings.',
  'accounts.',
  'files.',
  'linear.',
  'jira.',
  'agentSession.',
  'avatarInbox.'
]
const NEVER_METHODS = new Set(['ask.answer', 'heimdall:approve'])
// avatar.log and avatar.rules are the avatar.* methods the avatar may read; the rest are your verbs
const AVATAR_METHODS_OPEN_TO_THE_AVATAR = new Set(['avatar.log', 'avatar.rules'])
// workstream methods that are yours: they need user transport or refuse the workstream's agents
const USER_ONLY_METHODS = new Set([
  'workstream.setLiaisonEnabled',
  'workstream.ruleAdd',
  'workstream.ruleRemove',
  'workstream.decisionAnswer',
  'workstream.decisionReopen',
  'workstream.escalationAnswer'
])

const WATCHER_FENCE = {
  executionHostId: 'local',
  schedulerOwner: 'local_host_service',
  workspaceKey: 'local::/repos/acme/wt-1',
  revision: 3
}

function heimdallCommand(command: Record<string, unknown>): unknown {
  return { watcherId: 'w-1', expectedOwner: WATCHER_FENCE, command }
}

describe('AVATAR_VERBS', () => {
  it('maps every RPC verb to a method the runtime registers', () => {
    expect(
      RPC_VERBS.map((verb) => verb.method).filter((method) => !REGISTERED.has(method))
    ).toEqual([])
  })

  it('maps no verb to a streaming, user-only or never-listed method', () => {
    const streaming = new Set<string>(
      ALL_RPC_METHODS.filter((method) => 'stream' in method && method.stream === true).map(
        (method) => method.name
      )
    )
    const offLimits = RPC_VERBS.map((verb) => verb.method).filter(
      (method) =>
        streaming.has(method) ||
        USER_ONLY_METHODS.has(method) ||
        NEVER_METHODS.has(method) ||
        NEVER_PREFIXES.some((prefix) => method.startsWith(prefix)) ||
        (method.startsWith('avatar.') && !AVATAR_METHODS_OPEN_TO_THE_AVATAR.has(method))
    )

    expect(offLimits).toEqual([])
  })

  it('keeps in-host verbs off every RPC method', () => {
    for (const verb of CATALOG) {
      if (verb.binding === 'in-host') {
        expect(verb.method).toBeNull()
        expect(REGISTERED.has(verb.name)).toBe(false)
      }
    }
  })
})

describe('heimdall:command', () => {
  const verb = findAvatarVerb('heimdall:command')
  if (verb?.binding !== 'rpc') {
    throw new Error('heimdall:command must be an RPC verb')
  }

  it.each([
    { kind: 'approve', scope: { actionKind: 'merge', contentIdentity: 'c', evidenceKey: 'e' } },
    { kind: 'answer-question', messageId: 'm-1', body: 'yes' },
    { kind: 'answer-escalation', escalationId: 'esc-1', body: 'go ahead' },
    { kind: 'delete' },
    { kind: 'disarm' }
  ])('refuses kind $kind', (command) => {
    expect(verb.prepare(heimdallCommand(command), 'local').ok).toBe(false)
  })

  it('accepts the steering kinds, and marks only pause and stop-worker as stopping work', () => {
    const prepared = [
      { kind: 'pause' },
      { kind: 'resume' },
      { kind: 'stop-worker', dispatchId: 'd-1' },
      { kind: 'adjust-budget', budget: { wallClockActiveMs: 60_000, turns: null } },
      { kind: 'set-concurrency', maxConcurrency: 2 }
    ].map((command) => {
      const result = verb.prepare(heimdallCommand(command), 'local')
      if (!result.ok) {
        throw result.error
      }
      return { kind: command.kind, refusal: result.call.refusal, stopsWork: result.call.stopsWork }
    })

    expect(prepared).toEqual([
      { kind: 'pause', refusal: null, stopsWork: true },
      { kind: 'resume', refusal: null, stopsWork: false },
      { kind: 'stop-worker', refusal: null, stopsWork: true },
      { kind: 'adjust-budget', refusal: null, stopsWork: false },
      { kind: 'set-concurrency', refusal: null, stopsWork: false }
    ])
  })
})
