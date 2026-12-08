import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AvatarGateError } from './avatar-gate'
import {
  REMOTE_HOST,
  SESSION_ID,
  createGateHarness,
  inboxItem,
  userTurn
} from './avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'

const FoundVerbs = z.object({
  verbs: z.array(
    z.object({ name: z.string(), tier: z.string(), floor: z.string(), args: z.unknown() })
  )
})
const CHAT = { kind: 'chat', sessionId: 'chat-1' } as const
const NOW = 1_760_000_000_000

async function refusal(promise: Promise<unknown>): Promise<AvatarGateError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  )
  if (!(error instanceof AvatarGateError)) {
    throw new Error(`expected an AvatarGateError, got ${String(error)}`)
  }
  return error
}

describe('verbs.find', () => {
  it('finds a verb outside the core set, with its args and when it holds, the same way every time', async () => {
    const harness = createGateHarness()
    const call = () =>
      harness.gate.invoke(SESSION_ID, { verb: 'verbs.find', args: { need: 'file a bug' } })
    const first = await call()
    const second = await call()

    expect(first).toEqual(second)
    const { verbs } = FoundVerbs.parse(first.result)
    expect(verbs[0]?.name).toBe('issue.file')
    expect(verbs[0]).toMatchObject({ tier: 'found', floor: expect.stringContaining('on its own') })
    expect(verbs[0]?.args).toMatchObject({ type: 'object' })
  })

  it('caps the answer at the limit and never past 15', async () => {
    const harness = createGateHarness()
    const { result } = await harness.gate.invoke(SESSION_ID, {
      verb: 'verbs.find',
      args: { need: 'worktree workstream agent issue', limit: 3 }
    })
    expect(FoundVerbs.parse(result).verbs).toHaveLength(3)
    await expect(
      harness.gate.invoke(SESSION_ID, { verb: 'verbs.find', args: { need: 'x', limit: 99 } })
    ).rejects.toMatchObject({ code: 'invalid_args' })
  })
})

describe('agent.message', () => {
  const message = { target: CHAT, text: 'Yes, update the tests.' }

  it('sends to a chat without asking when its user has been quiet (SC-1)', async () => {
    const harness = createGateHarness(userTurn('nudge the agent'))
    harness.agent.presence = { lastPersonInputAt: NOW - 20 * 60_000, focused: false }
    await harness.gate.invoke(SESSION_ID, { verb: 'agent.message', args: message })

    expect(harness.floor.holds).toEqual([])
    expect(harness.agent.sent).toEqual([{ sessionId: 'chat-1', text: 'Yes, update the tests.' }])
  })

  it('holds a message to an agent you wrote to two minutes ago, showing it word for word (SC-6)', async () => {
    const harness = createGateHarness(userTurn('nudge the agent'))
    harness.agent.presence = { lastPersonInputAt: NOW - 2 * 60_000, focused: false }
    await harness.gate.invoke(SESSION_ID, { verb: 'agent.message', args: message })

    expect(harness.floor.holds[0]?.reasons).toEqual(['user-talking'])
    expect(harness.floor.holds[0]?.prompts).toEqual(['Yes, update the tests.'])
  })

  it('holds while a client reports you viewing the agent, and sends nothing when you decline', async () => {
    const harness = createGateHarness(userTurn('nudge the agent'))
    harness.agent.presence = { lastPersonInputAt: null, focused: true }
    harness.floor.outcome = 'declined'
    const error = await refusal(
      harness.gate.invoke(SESSION_ID, { verb: 'agent.message', args: message })
    )
    expect(error.code).toBe('avatar_floor_declined')
    expect(harness.agent.sent).toEqual([])
  })

  it('types into a terminal through the agent-only guard, noting its own write', async () => {
    const harness = createGateHarness(userTurn('nudge the agent'))
    await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.message',
      args: { target: { kind: 'terminal', handle: 'term-1' }, text: 'rerun the eval' }
    })
    expect(harness.agent.terminalWrites).toEqual(['term-1'])
    const sent = harness.rpc.mutations().find((call) => call.method === 'terminal.send')
    expect(sent?.params).toEqual({
      terminal: 'term-1',
      text: 'From your avatar:\nrerun the eval',
      enter: true,
      requireAgentStatus: 'sendable'
    })
  })

  it('refuses a paired host without the avatar agent methods, naming its version (SC-9)', async () => {
    const harness = createGateHarness(userTurn('nudge the agent'))
    harness.rpc.on(REMOTE_HOST, 'status.get', () => ({ capabilities: [], appVersion: '2026.1201' }))
    const error = await refusal(
      harness.gate.invoke(SESSION_ID, { verb: 'agent.message', args: message, host: REMOTE_HOST })
    )
    expect(error.code).toBe('not_on_host')
    expect(error.message).toContain('2026.1201')
    expect(harness.rpc.mutations()).toEqual([])
  })

  it('messages a chat on a paired host that has them, as the avatar and never as a plain send', async () => {
    const harness = createGateHarness(userTurn('nudge the agent'))
    harness.rpc.on(REMOTE_HOST, 'status.get', () => ({
      capabilities: ['avatar-agent.v1'],
      appVersion: '2026.1207'
    }))
    harness.rpc.on(REMOTE_HOST, 'avatarAgent.presence', () => ({
      lastPersonInputAt: null,
      focused: false
    }))
    await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.message',
      args: message,
      host: REMOTE_HOST
    })

    const methods = harness.rpc.mutations().map((call) => call.method)
    expect(methods).toEqual(['avatarAgent.message'])
  })
})

describe('question.answer', () => {
  it('answers under a confirmed rule that covers the question, without asking (SC-2)', async () => {
    const harness = createGateHarness(userTurn('check the billing loop'))
    const item = harness.stores.inbox.save(
      inboxItem({ kind: 'loop-paused', holdKey: 'loop:loop-billing:paused' })
    )
    const rule = harness.stores.rules.add(
      {
        text: 'resume paused billing loops',
        kind: 'judgment',
        action: null,
        scope: { kind: 'global', id: null },
        coversKinds: ['loop-paused']
      },
      'user'
    )
    const { result } = await harness.gate.invoke(SESSION_ID, {
      verb: 'question.answer',
      args: {
        source: { kind: 'inbox-item', itemId: item.id },
        answer: { optionId: 'resume' },
        ruleId: rule.id
      }
    })

    expect(harness.floor.holds).toEqual([])
    expect(result).toMatchObject({ item: { state: 'settled' } })
    expect(harness.rpc.mutations().map((call) => call.method)).toEqual(['loops:resume'])
  })

  it('holds an answer no rule covers, then sends it as drafted once you approve (SC-3)', async () => {
    const harness = createGateHarness(userTurn('check on the watcher'))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'heimdall:detail', () => ({
      watcher: {
        ownerFence: {
          executionHostId: 'local',
          schedulerOwner: 'local_host_service',
          workspaceKey: 'local::/repos/web',
          revision: 4
        },
        entry: { enrollment: { watcherId: 'w-1', repoId: 'repo-web', worktreeId: null } }
      },
      ledger: { entries: [] }
    }))
    await harness.gate.invoke(SESSION_ID, {
      verb: 'question.answer',
      args: {
        source: { kind: 'heimdall-escalation', watcherId: 'w-1', escalationId: 'esc-1' },
        answer: { text: 'Proceed, and note the API change in the PR.' }
      }
    })

    expect(harness.floor.holds[0]?.reasons).toEqual(['no-rule'])
    expect(harness.floor.holds[0]?.prompts).toEqual(['Proceed, and note the API change in the PR.'])
    const sent = harness.rpc.mutations().find((call) => call.method === 'heimdall:command')
    expect(sent?.params).toMatchObject({
      command: {
        kind: 'answer-escalation',
        escalationId: 'esc-1',
        body: 'Proceed, and note the API change in the PR.'
      }
    })
  })

  it('refuses a workstream decision outright', async () => {
    const harness = createGateHarness(userTurn('decide'))
    const item = harness.stores.inbox.save(
      inboxItem({ kind: 'workstream-decision', holdKey: 'workstream:ws-1:decision-1' })
    )
    const error = await refusal(
      harness.gate.invoke(SESSION_ID, {
        verb: 'question.answer',
        args: { source: { kind: 'inbox-item', itemId: item.id }, answer: { text: 'yes' } }
      })
    )
    expect(error.code).toBe('avatar_verb_refused')
    expect(harness.floor.holds).toEqual([])
    expect(harness.rpc.mutations()).toEqual([])
  })
})

describe('avatar.check', () => {
  it('reports a hold and its reasons without holding, logging or sending anything', async () => {
    const harness = createGateHarness(userTurn('change settings'))
    const before = harness.stores.log.list({}).length
    const { result } = await harness.gate.invoke(SESSION_ID, {
      verb: 'avatar.check',
      args: { verb: 'settings.set', args: { machineName: 'mac' } }
    })

    expect(result).toMatchObject({ outcome: 'would-hold', reasons: ['settings'] })
    expect(harness.floor.holds).toEqual([])
    expect(harness.rpc.mutations()).toEqual([])
    expect(harness.stores.log.list({}).length).toBe(before)
  })

  it('reports a refusal with its code, and that a rule covers a question', async () => {
    const harness = createGateHarness(userTurn('check'))
    const unknown = await harness.gate.invoke(SESSION_ID, {
      verb: 'avatar.check',
      args: { verb: 'terminal.send', args: {} }
    })
    expect(unknown.result).toMatchObject({ outcome: 'would-refuse', code: 'avatar_verb_refused' })

    const item = harness.stores.inbox.save(
      inboxItem({ kind: 'loop-paused', holdKey: 'loop:loop-billing:paused' })
    )
    const rule = harness.stores.rules.add(
      {
        text: 'resume',
        kind: 'judgment',
        action: null,
        scope: { kind: 'global', id: null },
        coversKinds: ['loop-paused']
      },
      'user'
    )
    const covered = await harness.gate.invoke(SESSION_ID, {
      verb: 'avatar.check',
      args: {
        verb: 'question.answer',
        args: {
          source: { kind: 'inbox-item', itemId: item.id },
          answer: { optionId: 'resume' },
          ruleId: rule.id
        }
      }
    })
    expect(covered.result).toMatchObject({ outcome: 'would-run', rule: rule.id })
  })
})

describe('routed verbs', () => {
  it('dispatches the route an intent verb chose, not its first method', async () => {
    const harness = createGateHarness(userTurn('look at the run'))
    await harness.gate.invoke(SESSION_ID, {
      verb: 'orchestration.read',
      args: { op: 'tasks' }
    })
    expect(harness.rpc.calls.map((call) => call.method)).toContain('orchestration.taskList')
  })
})
