import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../shared/structured-agent-session-projection'
import { TERMINAL_GUARDED_PROMPT_CAPABILITY } from '../../shared/terminal-guarded-prompt-capability'
import { AvatarGateError } from './avatar-gate'
import { CHAT_SESSION, REQUEST_ID, chatWithToolRequest } from './avatar-gate.approval-fixture'
import {
  BILLING_WORKTREE,
  REMOTE_HOST,
  SESSION_ID,
  createGateHarness,
  inboxItem,
  inboxTurn,
  userTurn
} from './avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError } from './avatar-rpc-port'
import { sendAvatarAgentMessage } from './avatar-agent-send'
import {
  avatarTerminalReportKey,
  endAvatarChatReportWait,
  pendingAvatarChatReport
} from './avatar-chat-follow-up'
import { fakeHost } from './avatar-runtime.test-fixture'
import { TEST_PI_AGENT } from '../runtime/structured-agent-roster.test-support'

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

it('shows the exact plugin action for review and sends nothing after a decline', async () => {
  const harness = createGateHarness(userTurn('append a note'))
  harness.floor.outcome = 'declined'
  const args = {
    pluginKey: 'lab.notebook',
    projectKey: 'folder:b',
    generation: '84966870-f316-4cc3-8cc1-38dfb17c8246',
    version: 1,
    name: 'append',
    input: { text: 'Review the changes' }
  }
  const error = await refusal(harness.gate.invoke(SESSION_ID, { verb: 'plugins.runAction', args }))
  expect(error.code).toBe('avatar_floor_declined')
  const [method, details] = harness.floor.holds[0].actionDetails ?? []
  expect(method).toBe('plugins.runAction')
  expect(JSON.parse(details)).toEqual(args)
  expect(harness.rpc.calls.some((call) => call.method === 'plugins.runAction')).toBe(false)

  const reviewed = createGateHarness(userTurn('append a note'))
  reviewed.floor.outcome = 'approved'
  await reviewed.gate.invoke(SESSION_ID, { verb: 'plugins.runAction', args })
  expect(reviewed.rpc.calls.filter((call) => call.method === 'plugins.runAction')).toEqual([
    { hostId: AVATAR_LOCAL_HOST_ID, method, params: args }
  ])
})

describe('verbs.find', () => {
  it('finds a verb outside the core set, with its args and when it holds, the same way every time', async () => {
    const harness = createGateHarness()
    const call = () =>
      harness.gate.invoke(SESSION_ID, { verb: 'verbs.find', args: { need: 'rename worktree' } })
    const first = await call()
    const second = await call()

    expect(first).toEqual(second)
    const { verbs } = FoundVerbs.parse(first.result)
    expect(verbs[0]?.name).toBe('worktree.set')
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

  afterEach(() => {
    for (const key of [CHAT.sessionId, avatarTerminalReportKey('term-1')]) {
      const wait = pendingAvatarChatReport(key)
      if (wait !== null) {
        endAvatarChatReportWait(wait)
      }
    }
  })

  it('sends to a chat without asking when its user has been quiet (SC-1)', async () => {
    const harness = createGateHarness(userTurn('nudge the agent'))
    harness.agent.presence = { lastPersonInputAt: NOW - 20 * 60_000, focused: false }
    await harness.gate.invoke(SESSION_ID, { verb: 'agent.message', args: message })

    expect(harness.floor.holds).toEqual([])
    expect(harness.agent.sent).toEqual([{ sessionId: 'chat-1', text: 'Yes, update the tests.' }])
  })

  it.each([BILLING_WORKTREE, 'folder:billing'])(
    'tracks a steered chat in %s for completion follow-up',
    async (worktreeId) => {
      const worker = fakeHost()
      const harness = createGateHarness(userTurn('ask the agent to fix the conflict'), {
        sendChat: (sessionId, text) =>
          sendAvatarAgentMessage(
            { host: async () => worker.host, avatarSessionId: () => SESSION_ID },
            sessionId,
            text
          )
      })
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.ps', () => ({
        worktrees: [
          {
            worktreeId,
            path: '/work/billing',
            agents: [
              {
                paneKey: structuredAgentSessionPaneKey(
                  structuredAgentSessionTabId(CHAT.sessionId),
                  CHAT.sessionId
                )
              }
            ]
          }
        ]
      }))

      await harness.gate.invoke(SESSION_ID, { verb: 'agent.message', args: message })

      expect(
        harness.stores.targets.findActive({
          kind: 'worktree',
          id: worktreeId,
          hostId: AVATAR_LOCAL_HOST_ID
        })
      ).not.toBeNull()
      expect(pendingAvatarChatReport(CHAT.sessionId)?.messageId).toBe(
        worker.sent[0]?.clientMessageId
      )
      harness.stores.database.close()
    }
  )

  it('still reports the send when the chat workspace cannot be read', async () => {
    const harness = createGateHarness(userTurn('nudge the agent'))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.ps', () => {
      throw new Error('unreachable')
    })

    const { result } = await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.message',
      args: message
    })

    expect(result).toEqual({ sent: true })
    expect(harness.agent.sent).toHaveLength(1)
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

  it('submits a terminal prompt through the agent-only guard, noting its own write', async () => {
    const harness = createGateHarness(userTurn('nudge the agent'))
    await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.message',
      args: { target: { kind: 'terminal', handle: 'term-1' }, text: 'rerun the eval' }
    })
    expect(harness.agent.terminalWrites).toEqual(['term-1'])
    const sends = harness.rpc.mutations().filter((call) => call.method === 'terminal.send')
    expect(sends.map((call) => call.params)).toEqual([
      {
        terminal: 'term-1',
        text: 'From your avatar:\nrerun the eval',
        enter: true,
        agentPrompt: true,
        requireAgentStatus: 'sendable'
      }
    ])
  })

  it.each([AVATAR_LOCAL_HOST_ID, REMOTE_HOST])(
    'refuses without a fallback when host %s does not accept verified prompt delivery',
    async (host) => {
      const harness = createGateHarness(userTurn('nudge the agent'))
      harness.rpc.on(host, 'status.get', () => ({
        capabilities: ['avatar-agent.v1', TERMINAL_GUARDED_PROMPT_CAPABILITY]
      }))
      harness.rpc.on(host, 'avatarAgent.presence', () => ({
        lastPersonInputAt: null,
        focused: false
      }))
      harness.rpc.on(host, 'avatarAgent.message', () => {
        throw new AvatarRpcCallError('invalid_argument', 'Older message schema')
      })
      harness.rpc.on(host, 'terminal.send', () => ({
        send: { accepted: false, bytesWritten: 0 }
      }))
      const error = await refusal(
        harness.gate.invoke(SESSION_ID, {
          verb: 'agent.message',
          args: { target: { kind: 'terminal', handle: 'term-1' }, text: 'rerun the eval' },
          host
        })
      )
      expect(error.code).toBe('avatar_state_changed')
      expect(
        harness.rpc.mutations().filter((call) => call.method === 'terminal.send')
      ).toHaveLength(1)
    }
  )

  it.each([false, true])(
    'messages a paired terminal using verified prompt support only when advertised: %s',
    async (verified) => {
      const harness = createGateHarness(userTurn('nudge the agent'))
      harness.rpc.on(REMOTE_HOST, 'status.get', () => ({
        capabilities: ['avatar-agent.v1', ...(verified ? [TERMINAL_GUARDED_PROMPT_CAPABILITY] : [])]
      }))
      harness.rpc.on(REMOTE_HOST, 'avatarAgent.presence', () => ({
        lastPersonInputAt: null,
        focused: false
      }))
      harness.rpc.on(REMOTE_HOST, 'avatarAgent.message', () => {
        throw new AvatarRpcCallError('invalid_argument', 'Older message schema')
      })
      harness.rpc.on(REMOTE_HOST, 'terminal.send', (params) => ({
        send: {
          accepted:
            verified ||
            !z.object({ text: z.string(), enter: z.literal(true) }).safeParse(params).success,
          bytesWritten: 1
        }
      }))

      const { result } = await harness.gate.invoke(SESSION_ID, {
        verb: 'agent.message',
        args: { target: { kind: 'terminal', handle: 'term-1' }, text: 'rerun the eval' },
        host: REMOTE_HOST
      })

      expect(result).toEqual({ sent: true })
      const sends = harness.rpc.mutations().filter((call) => call.method === 'terminal.send')
      const guard = { terminal: 'term-1', requireAgentStatus: 'sendable' }
      expect(sends.map((call) => call.params)).toEqual(
        verified
          ? [
              {
                ...guard,
                text: 'From your avatar:\nrerun the eval',
                enter: true,
                agentPrompt: true
              }
            ]
          : [
              { ...guard, text: 'From your avatar:\nrerun the eval' },
              { ...guard, enter: true }
            ]
      )
    }
  )

  it('messages a paired workstream by terminal handle without requiring a chat session or starting an agent', async () => {
    const harness = createGateHarness(userTurn('tell the digest workstream to merge when green'))
    harness.rpc.on(REMOTE_HOST, 'status.get', () => ({ capabilities: ['avatar-agent.v1'] }))
    harness.rpc.on(REMOTE_HOST, 'avatarAgent.presence', () => ({
      lastPersonInputAt: null,
      focused: false
    }))
    harness.rpc.on(REMOTE_HOST, 'avatarAgent.message', () => ({ queued: true }))
    const result = await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.message',
      host: REMOTE_HOST,
      args: { target: { kind: 'terminal', handle: 'term-1' }, text: 'Merge both when green.' }
    })
    expect(result.result).toEqual({ sent: true })
    expect(harness.rpc.mutations()).toEqual([
      {
        hostId: REMOTE_HOST,
        method: 'avatarAgent.message',
        params: {
          terminal: 'term-1',
          text: 'Merge both when green.',
          operationId: expect.any(String)
        }
      }
    ])
    expect(pendingAvatarChatReport(avatarTerminalReportKey('term-1'))).toBeNull()
  })

  it.each(['conflict', 'host_unreachable', 'agent_prompt_stalled'])(
    'never resends a paired terminal message after %s',
    async (code) => {
      const harness = createGateHarness(userTurn('tell the digest workstream to merge when green'))
      harness.rpc.on(REMOTE_HOST, 'status.get', () => ({ capabilities: ['avatar-agent.v1'] }))
      harness.rpc.on(REMOTE_HOST, 'avatarAgent.presence', () => ({
        lastPersonInputAt: null,
        focused: false
      }))
      harness.rpc.on(REMOTE_HOST, 'avatarAgent.message', () => {
        throw new AvatarRpcCallError(code, 'submission unknown')
      })
      await expect(
        harness.gate.invoke(SESSION_ID, {
          verb: 'agent.message',
          host: REMOTE_HOST,
          args: { target: { kind: 'terminal', handle: 'term-1' }, text: 'Merge both when green.' }
        })
      ).rejects.toMatchObject({
        code: code === 'agent_prompt_stalled' ? 'avatar_state_changed' : code
      })
      expect(harness.rpc.mutations().map((call) => call.method)).toEqual(['avatarAgent.message'])
    }
  )

  it('says the agent stopped when it exits while the message was held', async () => {
    const harness = createGateHarness(userTurn('nudge the agent'))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'terminal.send', () => {
      throw new AvatarRpcCallError('runtime_error', 'terminal_handle_stale')
    })
    const error = await refusal(
      harness.gate.invoke(SESSION_ID, {
        verb: 'agent.message',
        args: { target: { kind: 'terminal', handle: 'term-1' }, text: 'rerun the eval' }
      })
    )
    expect(error.code).toBe('avatar_state_changed')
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

describe('agent.interrupt', () => {
  it.each([AVATAR_LOCAL_HOST_ID, REMOTE_HOST])(
    'interrupts the terminal on %s without holding, attributing only local writes to the avatar',
    async (host) => {
      const harness = createGateHarness(userTurn("Wait, don't start the sound effects. Not now."))
      harness.agent.presence = { lastPersonInputAt: NOW, focused: true }
      harness.floor.outcome = 'declined'
      harness.rpc.on(host, 'status.get', () => ({ capabilities: ['avatar-agent.v1'] }))
      harness.rpc.on(host, 'terminal.send', () => {
        expect(harness.agent.terminalWrites).toEqual(
          host === AVATAR_LOCAL_HOST_ID ? ['sound-effects'] : []
        )
        return { send: { accepted: true } }
      })

      await harness.gate.invoke(SESSION_ID, {
        verb: 'agent.interrupt',
        host,
        args: { target: { kind: 'terminal', handle: 'sound-effects' } }
      })

      expect(harness.floor.holds).toEqual([])
      expect(harness.rpc.mutations()).toEqual([
        {
          hostId: host,
          method: 'terminal.send',
          params: {
            terminal: 'sound-effects',
            interrupt: true,
            requireAgentStatus: 'sendable'
          }
        }
      ])
      expect(harness.agent.sent).toEqual([])
      expect(harness.agent.terminalWrites).toEqual(
        host === AVATAR_LOCAL_HOST_ID ? ['sound-effects'] : []
      )
      harness.stores.database.close()
    }
  )

  it('does not hide a refused interrupt or fall back to a stop message', async () => {
    const harness = createGateHarness(userTurn('Stop the agent'))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'terminal.send', () => ({
      send: { accepted: false, bytesWritten: 0, refusedReason: 'no-agent' }
    }))

    const { result } = await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.interrupt',
      args: { target: { kind: 'terminal', handle: 'sound-effects' } }
    })

    expect(result).toMatchObject({ send: { accepted: false, refusedReason: 'no-agent' } })
    expect(harness.rpc.mutations()).toHaveLength(1)
    expect(harness.agent.sent).toEqual([])
    harness.stores.database.close()
  })

  it('refuses an unsupported paired host without sending terminal input', async () => {
    const harness = createGateHarness(userTurn('Stop the agent'))
    harness.rpc.on(REMOTE_HOST, 'status.get', () => ({ capabilities: [], appVersion: 'old' }))

    const error = await refusal(
      harness.gate.invoke(SESSION_ID, {
        verb: 'agent.interrupt',
        host: REMOTE_HOST,
        args: { target: { kind: 'terminal', handle: 'sound-effects' } }
      })
    )

    expect(error.code).toBe('not_on_host')
    expect(harness.rpc.mutations()).toEqual([])
    harness.stores.database.close()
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

  it('refuses an orchestration gate rather than resolving it without the Run binding', async () => {
    const harness = createGateHarness(userTurn('decide'))
    const error = await refusal(
      harness.gate.invoke(SESSION_ID, {
        verb: 'question.answer',
        args: { source: { kind: 'orchestration-gate', gateId: 'gate-1' }, answer: { text: 'go' } }
      })
    )
    expect(error.code).toBe('avatar_verb_refused')
    expect(error.message).toContain('coordinator')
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

type Harness = ReturnType<typeof createGateHarness>

async function check(harness: Harness, args: { verb: string; args: unknown; host?: string }) {
  const { result } = await harness.gate.invoke(SESSION_ID, { verb: 'avatar.check', args })
  return result
}

function untouched(harness: Harness, logRows: number): void {
  expect(harness.floor.holds).toEqual([])
  expect(harness.rpc.mutations()).toEqual([])
  expect(harness.stores.log.list({}).length).toBe(logRows)
}

describe('avatar.check as a dry run', () => {
  const approve = (decision: 'approve' | 'deny') => ({
    verb: 'approval.respond',
    args: {
      request: { kind: 'chat', sessionId: CHAT_SESSION, requestId: REQUEST_ID },
      decision
    }
  })

  it('judges an approval by the command it approves, and sends nothing', async () => {
    const harness = createGateHarness(userTurn('check on the billing-api agent'))
    const world = chatWithToolRequest(harness, {
      detail: JSON.stringify({ command: 'git status' })
    })
    const rows = harness.stores.log.list({}).length

    expect(await check(harness, approve('approve'))).toMatchObject({ outcome: 'would-run' })
    world.request.body.detail = JSON.stringify({ command: 'git push --force' })
    expect(await check(harness, approve('approve'))).toMatchObject({
      outcome: 'would-hold',
      reasons: ['approved-action']
    })
    expect(await check(harness, approve('deny'))).toMatchObject({ outcome: 'would-run' })
    untouched(harness, rows)
  })

  it('reports the rule that lifts a hold and what it lifts, and what still holds', async () => {
    const harness = createGateHarness(
      userTurn('remove the billing worktree', { screenWorktreeId: BILLING_WORKTREE })
    )
    harness.destructive.add('worktree.rm')
    const rule = harness.stores.rules.add(
      {
        text: 'remove merged worktrees',
        kind: 'action',
        action: { verb: 'worktree.rm', effect: 'allowFloor', condition: 'merged' },
        scope: { kind: 'repo', id: 'repo-billing' }
      },
      'user'
    )
    const state = (ahead: number) => {
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'git.status', () => ({
        upstreamStatus: { hasUpstream: true, ahead }
      }))
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.ps', () => ({
        worktrees: [
          { worktreeId: BILLING_WORKTREE, path: '/work/billing', linkedPR: { state: 'merged' } }
        ]
      }))
    }
    const rows = harness.stores.log.list({}).length
    const call = { verb: 'worktree.rm', args: { worktree: BILLING_WORKTREE } }

    state(0)
    expect(await check(harness, call)).toMatchObject({
      outcome: 'would-run',
      rule: rule.id,
      liftedReasons: ['destructive']
    })
    state(3)
    expect(await check(harness, call)).toMatchObject({
      outcome: 'would-hold',
      reasons: ['irreversible'],
      rule: rule.id
    })
    untouched(harness, rows)
  })

  it('prepares a read, so a bad call is refused as the gate would refuse it', async () => {
    const harness = createGateHarness(userTurn('look at the automation'))
    expect(await check(harness, { verb: 'automation.show', args: {} })).toMatchObject({
      outcome: 'would-refuse',
      code: 'invalid_args'
    })
    expect(await check(harness, { verb: 'status.get', args: {} })).toMatchObject({
      outcome: 'would-run',
      reasons: []
    })
    expect(harness.rpc.calls).toEqual([])
  })

  it('answers for the host the call names', async () => {
    const harness = createGateHarness(userTurn('remove it on the other mac'))
    const rows = harness.stores.log.list({}).length
    const call = { verb: 'worktree.rm', args: { worktree: BILLING_WORKTREE } }

    expect(await check(harness, { ...call, host: 'env-unknown' })).toMatchObject({
      outcome: 'would-refuse',
      code: 'host_not_paired'
    })
    const paired = await check(harness, { ...call, host: REMOTE_HOST })
    expect(paired).toMatchObject({ outcome: 'would-hold' })
    expect(harness.rpc.calls.some((rpcCall) => rpcCall.hostId === REMOTE_HOST)).toBe(true)
    untouched(harness, rows)
  })

  it('computes the hold of an in-host verb without removing anything', async () => {
    const harness = createGateHarness(inboxTurn([]))
    const narrowing = harness.stores.rules.add(
      {
        text: 'never merge',
        kind: 'action',
        action: { verb: 'hostedReview.merge', effect: 'refuse' },
        scope: { kind: 'global', id: null }
      },
      'user'
    )
    const rows = harness.stores.log.list({}).length

    expect(
      await check(harness, { verb: 'avatar_rule_remove', args: { ruleId: narrowing.id } })
    ).toMatchObject({ outcome: 'would-refuse', code: 'avatar_verb_refused' })
    expect(
      await check(harness, { verb: 'avatar_directive', args: { text: 'be brief' } })
    ).toMatchObject({ outcome: 'would-run', reasons: [] })

    harness.session.turn = userTurn('forget the rule')
    expect(
      await check(harness, { verb: 'avatar_rule_remove', args: { ruleId: narrowing.id } })
    ).toMatchObject({ outcome: 'would-hold', reasons: ['rule-removal'] })
    expect(harness.stores.rules.get(narrowing.id)).not.toBeNull()
    untouched(harness, rows)
  })

  it('reports a rule that refuses an in-host verb', async () => {
    const harness = createGateHarness(userTurn('settle it'))
    harness.stores.rules.add(
      {
        text: 'never settle for me',
        kind: 'action',
        action: { verb: 'avatar_settle', effect: 'refuse' },
        scope: { kind: 'global', id: null }
      },
      'user'
    )
    const item = harness.stores.inbox.save(
      inboxItem({ kind: 'loop-paused', holdKey: 'loop:loop-billing:paused' })
    )
    expect(
      await check(harness, {
        verb: 'avatar_settle',
        args: { itemId: item.id, ruleId: 'rule', answer: { optionId: 'resume' } }
      })
    ).toMatchObject({ outcome: 'would-refuse', code: 'avatar_rule_refused' })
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

describe('a launch that asks before it runs commands', () => {
  // the person's own request from the avatar chat
  const REQUEST =
    "Start a Claude on Pando in its own terminal, and this time have it ask me before it runs commands, not full access. The job: `pando rename <old> <new>`, which renames a worktree's folder and its branch together. If Pando can already do that, say so and stop. Codex reviews, merge when green."
  const launch = {
    worktree: BILLING_WORKTREE,
    agent: 'claude',
    surface: 'terminal',
    prompt:
      'Add `pando rename <old> <new>`, which renames a worktree folder and its branch together.',
    permissionMode: 'ask'
  }

  it('refuses on a paired host that would drop the choice, rather than starting with full access', async () => {
    const harness = createGateHarness(userTurn(REQUEST))
    harness.rpc.on(REMOTE_HOST, 'status.get', () => ({
      capabilities: ['avatar-agent.v1'],
      appVersion: '2026.1201'
    }))
    for (const call of [
      { verb: 'agent.launch', args: launch },
      {
        verb: 'worktree.create',
        args: { repo: 'repo-billing', agent: 'claude', permissionMode: 'ask' }
      }
    ]) {
      const error = await refusal(harness.gate.invoke(SESSION_ID, { ...call, host: REMOTE_HOST }))
      expect(error.code).toBe('not_on_host')
      expect(error.message).toContain('asks before it runs commands')
      expect(error.message).toContain('2026.1201')
    }
    expect(harness.rpc.mutations()).toEqual([])
    expect(harness.floor.holds).toEqual([])
  })

  it('sends the choice to a paired host that honours it', async () => {
    const harness = createGateHarness(userTurn(REQUEST))
    harness.rpc.on(REMOTE_HOST, 'status.get', () => ({
      capabilities: ['avatar-agent.v1', 'agent-launch-picker.v1']
    }))
    await harness.gate.invoke(SESSION_ID, { verb: 'agent.launch', args: launch, host: REMOTE_HOST })
    const sent = harness.rpc.mutations().find((call) => call.method === 'agent.launch')
    expect(sent?.params).toMatchObject({ sessionOptions: { permissionMode: 'ask' } })
  })

  function withLaunchSettings(
    harness: ReturnType<typeof createGateHarness>,
    settings: {
      agentCmdOverrides?: Record<string, string>
      agentDefaultArgs?: Record<string, string>
    },
    hostId: string = AVATAR_LOCAL_HOST_ID
  ): void {
    harness.rpc.on(hostId, 'settings.getAgentLaunch', () => ({
      settings: { agentCmdOverrides: {}, agentDefaultArgs: {}, ...settings }
    }))
  }

  it('starts the person’s Claude asking when the settings give it full access', async () => {
    const harness = createGateHarness(userTurn(REQUEST))
    withLaunchSettings(harness, { agentDefaultArgs: { claude: '--dangerously-skip-permissions' } })
    await harness.gate.invoke(SESSION_ID, { verb: 'agent.launch', args: launch })
    const sent = harness.rpc.mutations().find((call) => call.method === 'agent.launch')
    expect(sent?.params).toMatchObject({ sessionOptions: { permissionMode: 'ask' } })
  })

  it('refuses rather than loosen settings that already check more than asking', async () => {
    for (const [agent, args] of [
      ['claude', '--permission-mode plan'],
      ['claude', '--permission-mode dontAsk'],
      ['codex', '--sandbox read-only --ask-for-approval untrusted']
    ]) {
      const harness = createGateHarness(userTurn(REQUEST))
      withLaunchSettings(harness, { agentDefaultArgs: { [agent]: args } })
      for (const call of [
        { verb: 'agent.launch', args: { ...launch, agent } },
        {
          verb: 'worktree.create',
          args: { repo: 'repo-billing', agent, permissionMode: 'ask' }
        }
      ]) {
        const error = await refusal(harness.gate.invoke(SESSION_ID, call))
        expect(error.code).toBe('avatar_verb_refused')
        expect(error.message).toContain(args)
      }
      expect(harness.rpc.mutations()).toEqual([])
    }
  })

  it('refuses when the agent’s command override grants its own access', async () => {
    for (const [agent, override] of [
      ['claude', 'claude --dangerously-skip-permissions'],
      ['codex', 'codex --dangerously-bypass-approvals-and-sandbox']
    ]) {
      const harness = createGateHarness(userTurn(REQUEST))
      withLaunchSettings(harness, {
        agentCmdOverrides: { [agent]: override },
        agentDefaultArgs: { [agent]: '' }
      })
      const error = await refusal(
        harness.gate.invoke(SESSION_ID, { verb: 'agent.launch', args: { ...launch, agent } })
      )
      expect(error.code).toBe('avatar_verb_refused')
      expect(error.message).toContain(override)
      expect(harness.rpc.mutations()).toEqual([])
    }
  })

  it('judges the agent the host will start, even with spaces around its name', async () => {
    // AgentIdArg trims, so "claude " launches claude and must be checked as claude
    for (const [agent, settings, shown] of [
      [
        'claude ',
        { agentDefaultArgs: { claude: '--permission-mode plan' } },
        '--permission-mode plan'
      ],
      [
        'claude ',
        {
          agentCmdOverrides: { claude: 'claude --dangerously-skip-permissions' },
          agentDefaultArgs: { claude: '' }
        },
        'claude --dangerously-skip-permissions'
      ],
      [' codex', { agentDefaultArgs: { codex: '--sandbox read-only' } }, '--sandbox read-only']
    ] as const) {
      for (const call of [
        { verb: 'agent.launch', args: { ...launch, agent } },
        { verb: 'worktree.create', args: { repo: 'repo-billing', agent, permissionMode: 'ask' } }
      ]) {
        const harness = createGateHarness(userTurn(REQUEST))
        withLaunchSettings(harness, settings)
        const error = await refusal(harness.gate.invoke(SESSION_ID, call))
        expect(error.code).toBe('avatar_verb_refused')
        expect(error.message).toContain(shown)
        expect(harness.rpc.mutations()).toEqual([])
      }
    }
  })

  it('refuses a plugin chat that can’t ask, before any session is created', async () => {
    for (const args of [
      { ...launch, agent: TEST_PI_AGENT, surface: undefined },
      { ...launch, agent: 'chat', engine: TEST_PI_AGENT, surface: undefined },
      { ...launch, agent: TEST_PI_AGENT, surface: 'chat' }
    ]) {
      const harness = createGateHarness(userTurn(REQUEST))
      const error = await refusal(harness.gate.invoke(SESSION_ID, { verb: 'agent.launch', args }))
      expect(error.code).toBe('avatar_verb_refused')
      expect(error.message).toContain('can’t ask before they run commands')
      expect(harness.rpc.mutations()).toEqual([])
    }
    const harness = createGateHarness(userTurn(REQUEST))
    const error = await refusal(
      harness.gate.invoke(SESSION_ID, {
        verb: 'worktree.create',
        args: { repo: 'repo-billing', agent: TEST_PI_AGENT, permissionMode: 'ask' }
      })
    )
    expect(error.code).toBe('avatar_verb_refused')
    expect(error.message).toContain('can’t ask before they run commands')
    expect(harness.rpc.mutations()).toEqual([])
  })

  it('decides from the settings of the host that will run the agent', async () => {
    const harness = createGateHarness(userTurn(REQUEST))
    harness.rpc.on(REMOTE_HOST, 'status.get', () => ({
      capabilities: ['avatar-agent.v1', 'agent-launch-picker.v1']
    }))
    withLaunchSettings(harness, { agentDefaultArgs: { claude: '--dangerously-skip-permissions' } })
    withLaunchSettings(
      harness,
      { agentDefaultArgs: { claude: '--permission-mode plan' } },
      REMOTE_HOST
    )
    const error = await refusal(
      harness.gate.invoke(SESSION_ID, { verb: 'agent.launch', args: launch, host: REMOTE_HOST })
    )
    expect(error.code).toBe('avatar_verb_refused')
    expect(harness.rpc.calls).toContainEqual({
      hostId: REMOTE_HOST,
      method: 'settings.getAgentLaunch',
      params: null
    })
    expect(harness.rpc.mutations()).toEqual([])
  })
})

describe('agent.message to an agent that agent sleep stopped', () => {
  // the person's request from the round-18 evidence; the handles stand in for the slept and woken pane
  const ASK =
    "Ask the Claude that built the week goal in the digest service, that same one, not a new one: when a new week starts, what happens to last week's goal, and did it leave anything unfinished? Tell me in two lines."
  const SLEPT = 'term-slept'
  const WOKEN = 'term-woken'

  afterEach(() => {
    for (const handle of [SLEPT, WOKEN]) {
      const wait = pendingAvatarChatReport(avatarTerminalReportKey(handle))
      if (wait !== null) {
        endAvatarChatReportWait(wait)
      }
    }
  })

  function sleptAgentHarness(whileWaking: (harness: ReturnType<typeof createGateHarness>) => void) {
    const harness = createGateHarness(userTurn(ASK))
    let awake = false
    const port = harness.gate.deps.agent
    port.sleepingAgent = (handle) =>
      handle === SLEPT && !awake
        ? { worktreeId: BILLING_WORKTREE, paneKey: 'tab-1:leaf-1', agent: 'claude' }
        : null
    port.wakeSleepingAgents = () => {
      awake = true
      return true
    }
    port.liveHandleForPane = () => (awake ? WOKEN : null)
    port.waitForWokenAgent = async () => {
      whileWaking(harness)
      return true
    }
    return harness
  }

  const terminalSends = (harness: ReturnType<typeof createGateHarness>) =>
    harness.rpc.mutations().filter((call) => call.method === 'terminal.send')

  it('sends nothing when the owner stops the turn while the agent wakes', async () => {
    const controller = new AbortController()
    const harness = sleptAgentHarness(() => controller.abort())
    const error = await refusal(
      harness.gate.invoke(
        SESSION_ID,
        { verb: 'agent.message', args: { target: { kind: 'terminal', handle: SLEPT }, text: ASK } },
        controller.signal
      )
    )
    expect(error.code).toBe('avatar_floor_cancelled')
    expect(error.message).toBe('You stopped this, so nothing was sent.')
    expect(terminalSends(harness)).toEqual([])
  })

  it('sends nothing when the turn has ended by the time the agent is ready', async () => {
    const harness = sleptAgentHarness((current) => {
      current.session.turn = null
    })
    const error = await refusal(
      harness.gate.invoke(SESSION_ID, {
        verb: 'agent.message',
        args: { target: { kind: 'terminal', handle: SLEPT }, text: ASK }
      })
    )
    expect(error.code).toBe('avatar_floor_cancelled')
    expect(terminalSends(harness)).toEqual([])
  })

  it('delivers once to the woken handle while the turn is still running', async () => {
    const harness = sleptAgentHarness(() => undefined)
    const { result } = await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.message',
      args: { target: { kind: 'terminal', handle: SLEPT }, text: ASK }
    })
    expect(result).toEqual({ sent: true })
    const sends = terminalSends(harness)
    expect(sends).toHaveLength(1)
    expect(sends[0]?.params).toMatchObject({ terminal: WOKEN, enter: true })
  })
})
