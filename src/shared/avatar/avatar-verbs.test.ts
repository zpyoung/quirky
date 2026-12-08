import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { ALL_RPC_METHODS } from '../../main/runtime/rpc/methods'
import type { AvatarRpcVerb, AvatarVerb } from './avatar-verb-definition'
import { AVATAR_VERBS, findAvatarVerb } from './avatar-verbs'

const CATALOG: readonly AvatarVerb[] = AVATAR_VERBS
const RPC_VERBS = CATALOG.filter((verb): verb is AvatarRpcVerb => verb.binding === 'rpc')
const ROUTED_METHODS = RPC_VERBS.flatMap((verb) => verb.methods)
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
// methods under a never prefix that a catalog verb reaches by design: reads, one chat's cancel and approval
const OPENED_UNDER_NEVER_PREFIXES = new Set([
  'terminal.read',
  'settings.get',
  'settings.update',
  'jira.getIssue',
  'jira.listIssues',
  'jira.searchIssues',
  'linear.issueContext',
  'linear.agentIssueList',
  'linear.agentSearchIssues',
  'agentSession.history',
  'agentSession.cancel',
  'agentSession.respondToApproval'
])
const NEVER_METHODS = new Set(['ask.answer', 'heimdall:approve'])
// avatar.log is the one avatar.* method the avatar may read; the rest are your verbs
const AVATAR_METHODS_OPEN_TO_THE_AVATAR = new Set(['avatar.log'])
// workstream methods that are yours: they need user transport or refuse the workstream's agents
const USER_ONLY_METHODS = new Set([
  'workstream.setLiaisonEnabled',
  'workstream.decisionSettle',
  'workstream.decisionAnswer',
  'workstream.decisionReopen',
  'workstream.escalationAnswer'
])

// avatar.rules reads the host's own rule store, as the same-named RPC method does for the CLI
const IN_HOST_VERBS_NAMED_LIKE_A_METHOD = new Set(['avatar.rules'])
// scope and target carry open enums that JSON schema can't express; the tool converts them leniently
const LENIENT_JSON_SCHEMA_VERBS = new Set(['avatar_rule_add', 'avatar_directive'])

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
    expect(ROUTED_METHODS.filter((method) => !REGISTERED.has(method))).toEqual([])
  })

  it('lists the method of every plain verb, and the first route of an intent verb, in methods', () => {
    for (const verb of RPC_VERBS) {
      expect(verb.methods, verb.name).toContain(verb.method)
    }
  })

  it('maps no verb to a streaming, user-only or never-listed method', () => {
    const streaming = new Set<string>(
      ALL_RPC_METHODS.filter((method) => 'stream' in method && method.stream === true).map(
        (method) => method.name
      )
    )
    const offLimits = ROUTED_METHODS.filter(
      (method) =>
        streaming.has(method) ||
        USER_ONLY_METHODS.has(method) ||
        NEVER_METHODS.has(method) ||
        (!OPENED_UNDER_NEVER_PREFIXES.has(method) &&
          NEVER_PREFIXES.some((prefix) => method.startsWith(prefix))) ||
        (method.startsWith('avatar.') && !AVATAR_METHODS_OPEN_TO_THE_AVATAR.has(method))
    )

    expect(offLimits).toEqual([])
  })

  it('keeps in-host verbs off every RPC method', () => {
    for (const verb of CATALOG) {
      if (verb.binding === 'in-host') {
        expect(verb.method).toBeNull()
        expect(REGISTERED.has(verb.name) && !IN_HOST_VERBS_NAMED_LIKE_A_METHOD.has(verb.name)).toBe(
          false
        )
      }
    }
  })
})

describe('the catalog', () => {
  const names = CATALOG.map((verb) => verb.name)

  it('names each verb once', () => {
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([])
  })

  it('keeps the core tier between 20 and 28 verbs', () => {
    const core = CATALOG.filter((verb) => verb.tier === 'core')

    expect(core.length, core.map((verb) => verb.name).join(', ')).toBeGreaterThanOrEqual(20)
    expect(core.length, core.map((verb) => verb.name).join(', ')).toBeLessThanOrEqual(28)
  })

  it('tags the verbs the spec names as core', () => {
    const core = new Set(CATALOG.filter((verb) => verb.tier === 'core').map((verb) => verb.name))
    const expected = [
      'status.get',
      'worktree.list',
      'worktree.show',
      'workstream.list',
      'workstream.get',
      'ask.snapshot',
      'agent.list',
      'agent.read',
      'agent.message',
      'question.answer',
      'approval.respond',
      'avatar.rules',
      'avatar.check',
      'verbs.find'
    ]

    expect(expected.filter((name) => !core.has(name))).toEqual([])
  })

  it('gives every found verb keywords for verbs.find to match', () => {
    expect(
      CATALOG.filter((verb) => verb.tier === 'found' && verb.keywords.length === 0).map(
        (verb) => verb.name
      )
    ).toEqual([])
  })

  it('converts every verb args schema to JSON schema for verbs.find', () => {
    for (const verb of CATALOG.filter(
      (candidate) => !LENIENT_JSON_SCHEMA_VERBS.has(candidate.name)
    )) {
      expect(() => z.toJSONSchema(verb.args), verb.name).not.toThrow()
    }
  })

  it('never routes workstream.decision to a method that settles or answers', () => {
    const decision = findAvatarVerb('workstream.decision')

    expect(decision?.binding === 'rpc' ? decision.methods : []).toEqual([
      'workstream.decisionRequest',
      'workstream.decisionPass',
      'workstream.escalate'
    ])
  })

  it('marks removal verbs and heimdall:command destructive and no other verb', () => {
    expect(
      RPC_VERBS.filter((verb) => verb.destructive)
        .map((verb) => verb.name)
        .toSorted()
    ).toEqual(['automation.remove', 'heimdall.remove', 'heimdall:command', 'orchestration.abandon'])
  })

  it('gives only housekeeping writes and agent.message free authority', () => {
    expect(
      CATALOG.filter((verb) => verb.authority === 'free')
        .map((verb) => verb.name)
        .toSorted()
    ).toEqual([
      'agent.message',
      'issue.comment',
      'issue.file',
      'issue.update',
      'notification.dismiss',
      'tag.create',
      'worktree.set'
    ])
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
    { kind: 'delete' }
  ])('refuses kind $kind', (command) => {
    expect(verb.prepare(heimdallCommand(command), 'local').ok).toBe(false)
  })

  it('accepts the steering kinds and disarm, and marks only pause and stop-worker as stopping work', () => {
    const prepared = [
      { kind: 'pause' },
      { kind: 'resume' },
      { kind: 'disarm' },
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
      { kind: 'disarm', refusal: null, stopsWork: false },
      { kind: 'stop-worker', refusal: null, stopsWork: true },
      { kind: 'adjust-budget', refusal: null, stopsWork: false },
      { kind: 'set-concurrency', refusal: null, stopsWork: false }
    ])
  })
})

describe('per-call flags of the catalog', () => {
  function prepared(name: string, args: unknown) {
    const verb = findAvatarVerb(name)
    if (verb?.binding !== 'rpc') {
      throw new Error(`${name} must be an RPC verb`)
    }
    const result = verb.prepare(args, 'local')
    if (!result.ok) {
      throw result.error
    }
    return result.call
  }

  it('marks only a disarm of heimdall:command as destructive', () => {
    expect(prepared('heimdall:command', heimdallCommand({ kind: 'disarm' })).destructive).toBe(true)
    expect(prepared('heimdall:command', heimdallCommand({ kind: 'pause' })).destructive).toBe(false)
  })

  it('marks only worker-start and dispatch of orchestration.run as starting work', () => {
    const calls = [
      { args: { op: 'worker-start', from: 'f', task: 't' }, startsWork: true },
      { args: { op: 'dispatch', task: 't' }, startsWork: true },
      { args: { op: 'worker-stop', dispatch: 'd' }, startsWork: false },
      { args: { op: 'gate-create', task: 't', question: 'q' }, startsWork: false },
      { args: { op: 'task-update', id: 't', status: 'ready' }, startsWork: false }
    ]
    expect(
      calls.map(({ args }) => prepared('orchestration.run', args).startsWork)
    ).toEqual(calls.map((entry) => entry.startsWork))
  })
})
