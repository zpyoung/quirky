import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../shared/agent-status-ipc-payload'
import type { InboxBatch } from '../../shared/avatar/avatar-types'
import type { AvatarAgentPresence } from '../../shared/avatar/avatar-agent-contract'
import {
  avatarTerminalReportKey,
  endAvatarChatReportWait,
  pendingAvatarChatReport
} from './avatar-chat-follow-up'
import { AvatarDatabase } from './avatar-database'
import { createFakeRpc } from './avatar-gate.test-fixture'
import { AvatarHold } from './avatar-hold'
import { createInboxStoreHoldPersistence } from './avatar-hold-persistence'
import { AvatarInbox } from './avatar-inbox'
import { AvatarSettlement } from './avatar-settle'
import { createAvatarStores } from './avatar-stores'
import {
  createAvatarTerminalQuestionReader,
  createAvatarTerminalQuestions,
  offerAvatarTerminalQuestion
} from './avatar-terminal-questions'
import { NeedsYouLedger, setNeedsYouLedger } from '../needs-you/needs-you-ledger'
import { PermissionSource } from '../needs-you/sources/permission'
import { AVATAR_VERBS } from '../../shared/avatar/avatar-verbs'

const NOW = Date.UTC(2026, 11, 23, 12)
const PANE = 'tab-1:11111111-1111-4111-8111-111111111111'
const MESSAGE =
  '1. Add Rename with Save and Cancel.\n2. Keep every other detail unchanged.\n\nDo I have your go-ahead to build WRK-23?'
const COMPOSER = ['', '› ', '  gpt-6.3-astra low · ~/work/rename']
const cleanups: (() => void)[] = []
afterEach(() => {
  setNeedsYouLedger(null)
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

function setup(worktreeId = 'repo-1::/work/rename', present = true, message = MESSAGE) {
  const database = new AvatarDatabase(':memory:')
  const stores = createAvatarStores(database)
  const persistence = createInboxStoreHoldPersistence(stores.inbox)
  const deliver = vi.fn(async () => true)
  const hold = new AvatarHold({
    hostId: 'local',
    persistence,
    deliver,
    hasReceipt: () => false,
    now: () => NOW
  })
  if (present) {
    hold.setPresence({ avatarHostId: 'this-runtime', expiresAt: NOW + 100_000 })
  }
  const ledger = new NeedsYouLedger({ hold, persistence, hostId: 'local', now: () => NOW })
  setNeedsYouLedger(ledger)
  const wakes: InboxBatch[] = []
  const inbox = new AvatarInbox({
    stores,
    wake: (batch) => {
      wakes.push(batch)
      return true
    },
    now: () => NOW
  })
  const stop = hold.onItem((item) => inbox.add(item))
  const state: {
    row: AgentStatusIpcPayload | null
    handle: string | null
    beforePresence?: () => void
    readScreen: () => { source: string; tail: string[]; draft?: string }
  } = {
    handle: 'term_codex',
    readScreen: () => ({ source: 'screen', tail: [...message.split('\n'), ...COMPOSER] }),
    row: {
      paneKey: PANE,
      worktreeId,
      connectionId: null,
      agentType: 'codex',
      state: 'waiting',
      mainAgent: { state: 'done', stateStartedAt: NOW - 4_000 },
      stateStartedAt: NOW - 4_000,
      receivedAt: NOW - 4_000,
      prompt: 'Rename a saved formation',
      lastAssistantMessage: message
    }
  }
  const source = new PermissionSource({
    ledger: () => ledger,
    readHookRow: () => state.row,
    workspaceOfRow: () => ({ worktreeId, sshHostId: null }),
    now: () => NOW
  })
  const rpc = createFakeRpc()
  rpc.on('local', 'terminal.read', () => ({ terminal: state.readScreen() }))
  const presence: AvatarAgentPresence = { lastPersonInputAt: null, focused: false }
  const terminalWrites = vi.fn()
  const port = createAvatarTerminalQuestions({
    read: createAvatarTerminalQuestionReader({ row: () => state.row, handle: () => state.handle }),
    rpc,
    agent: {
      presence: async () => {
        state.beforePresence?.()
        return presence
      },
      sendChat: async () => {},
      noteTerminalWrite: terminalWrites
    },
    now: () => NOW
  })
  const settlement = new AvatarSettlement({
    stores,
    rpc,
    hold,
    terminalQuestions: port,
    now: () => NOW
  })
  const item = source.itemFor(PANE)
  if (!item) {
    throw new Error('The terminal question did not reach Needs you')
  }
  const rule = stores.rules.add(
    {
      text: 'When an agent asks to go ahead with something I already asked for, answer yes yourself. Real choices are not covered.',
      kind: 'judgment',
      action: null,
      coversKinds: ['ask'],
      scope: { kind: 'global', id: null }
    },
    'user'
  )
  offerAvatarTerminalQuestion(item, port)
  const report = wakes[0]?.items[0]
  const digest = report?.originalText.match(/expectedQuestionDigest ([a-f0-9]{64})/)?.[1]
  const settle = (expectedQuestionDigest = digest) => {
    const verb = AVATAR_VERBS.find((candidate) => candidate.name === 'avatar_settle')
    if (!verb) {
      throw new Error('Settlement verb is unavailable')
    }
    return settlement.run(
      'avatar_settle',
      verb.args.parse({
        itemId: item.id,
        ruleId: rule.id,
        expectedQuestionDigest,
        answer: { text: 'Yes, go ahead.' }
      }),
      { sessionId: 'avatar-session', turn: null }
    )
  }
  cleanups.push(() => {
    const wait = pendingAvatarChatReport(avatarTerminalReportKey('term_codex'))
    if (wait !== null) {
      endAvatarChatReportWait(wait)
    }
    stop()
    inbox.dispose()
    ledger.dispose()
    hold.dispose()
    database.close()
  })
  return {
    stores,
    hold,
    ledger,
    source,
    rpc,
    sends: () => rpc.calls.filter((call) => call.method === 'terminal.send'),
    state,
    presence,
    terminalWrites,
    port,
    item,
    rule,
    settle,
    settlement,
    wakes,
    deliver
  }
}

describe('avatar replies to issue-started terminal go-aheads', () => {
  it.each(['repo-1::/work/rename', 'folder:notes'])(
    'wakes once and records the guarded answer on the original wait in %s',
    async (workspace) => {
      const h = setup(workspace)
      expect(
        h.stores.targets.findActive({ kind: 'worktree', id: workspace, hostId: 'local' })
      ).toBeNull()
      expect(h.wakes).toHaveLength(1)
      expect(h.wakes[0]?.items[0]).toMatchObject({
        kind: 'finished',
        source: { kind: 'terminal-question', id: h.item.id },
        directNotice: null
      })
      offerAvatarTerminalQuestion(h.item, h.port)
      expect(h.wakes).toHaveLength(1)
      expect(h.ledger.snapshot().filter((item) => item.counted)).toHaveLength(1)
      h.rpc.on('local', 'terminal.send', () => {
        h.state.row = h.state.row && {
          ...h.state.row,
          state: 'working',
          lastAssistantMessage: undefined
        }
        h.source.observe({
          kind: 'moved',
          paneKey: PANE,
          workspace: { worktreeId: workspace, sshHostId: null },
          from: 'needs-you',
          to: 'working',
          at: NOW,
          transition: null
        })
        return { send: { accepted: true } }
      })

      await expect(h.settle()).resolves.toMatchObject({ item: { state: 'settled' } })

      expect(h.rpc.mutations()).toEqual([
        {
          hostId: 'local',
          method: 'terminal.read',
          params: { terminal: 'term_codex', screen: true }
        },
        {
          hostId: 'local',
          method: 'terminal.send',
          params: {
            terminal: 'term_codex',
            text: 'From your avatar:\nYes, go ahead.',
            enter: true,
            agentPrompt: true,
            requireAgentStatus: 'sendable'
          }
        }
      ])
      expect(h.terminalWrites).toHaveBeenCalledWith('term_codex', NOW)
      expect(h.stores.inbox.get(h.item.id)).toMatchObject({
        state: 'settled',
        resolution: { by: 'rule', ruleId: h.rule.id },
        settledBy: { ruleId: h.rule.id, actions: ['terminal.send'] }
      })
      expect(h.ledger.snapshot().filter((item) => item.counted)).toEqual([])
      expect(h.stores.log.list()).toMatchObject([
        {
          kind: 'settled-for-you',
          body: { itemId: h.item.id, ruleId: h.rule.id }
        }
      ])
      await expect(h.settle()).rejects.toMatchObject({ code: 'avatar_cannot_settle' })
      expect(h.sends()).toHaveLength(1)
    }
  )

  it('does not recreate an answered wait while the terminal still reports its old question', async () => {
    const h = setup()
    await h.settle()
    expect(h.source.itemFor(PANE)).toBeNull()
    expect(h.source.itemFor(PANE)).toBeNull()
    expect(h.ledger.snapshot().filter((item) => item.counted)).toEqual([])
    expect(h.wakes).toHaveLength(1)
    expect(h.sends()).toHaveLength(1)
    h.state.row = h.state.row && { ...h.state.row, stateStartedAt: NOW - 3_000 }
    const next = h.source.itemFor(PANE)
    expect(next?.id).not.toBe(h.item.id)
    expect(next?.counted).toBe(true)
  })

  it('rejects an answer to an earlier version even if the same wait record was updated', async () => {
    const h = setup()
    h.state.row = h.state.row && {
      ...h.state.row,
      lastAssistantMessage: 'Should I also delete all saved formations?'
    }
    const next = h.source.itemFor(PANE)
    expect(next).toMatchObject({ context: 'Should I also delete all saved formations?' })
    expect(next?.id).not.toBe(h.item.id)
    await expect(h.settle()).rejects.toMatchObject({ code: 'avatar_cannot_settle' })
    expect(h.rpc.mutations()).toEqual([])
    expect(h.stores.inbox.get(h.item.id)?.resolution).not.toBeNull()
  })

  it.each([
    { interactivePrompt: '{"questions":[{"title":"Trust this folder?"}]}' },
    { toolName: 'Bash', toolInput: 'rm -rf formations' },
    { stateStartedAt: NOW - 3_000 },
    { restoredUnconfirmed: true },
    { structuredHost: 'owned' as const }
  ])('leaves a changed or interactive terminal wait alone: %j', async (change) => {
    const h = setup()
    h.state.row = h.state.row && { ...h.state.row, ...change }
    offerAvatarTerminalQuestion(h.item, h.port)
    await expect(h.settle()).rejects.toMatchObject({
      detail: { reason: 'terminal-question-unavailable' }
    })
    expect(h.rpc.mutations()).toEqual([])
    expect(h.wakes).toHaveLength(1)
  })

  it('does not send while the person is talking to the terminal', async () => {
    const h = setup()
    h.presence.focused = true
    await expect(h.settle()).rejects.toMatchObject({ code: 'avatar_cannot_settle' })
    expect(h.rpc.mutations()).toEqual([])
    expect(h.stores.inbox.get(h.item.id)).toMatchObject({ state: 'direct', resolution: null })
  })

  it('does not leave a rule receipt when the source ends while presence is being checked', async () => {
    const h = setup()
    h.state.beforePresence = () => {
      h.state.row = h.state.row && {
        ...h.state.row,
        state: 'working',
        lastAssistantMessage: undefined
      }
      h.source.itemFor(PANE)
    }
    await expect(h.settle()).rejects.toMatchObject({ code: 'avatar_state_changed' })
    expect(h.rpc.mutations()).toEqual([])
    expect(h.stores.inbox.get(h.item.id)).toMatchObject({
      state: 'resolved',
      resolution: { by: 'source' },
      settledBy: null
    })
  })

  it.each([
    {
      // another agent posted a Stop hook with this pane key; the terminal's own agent asked this
      name: 'shows another question',
      readScreen: () => ({
        source: 'screen',
        tail: ['• Should I delete the release branch?', ...COMPOSER]
      }),
      reason: 'question-not-shown',
      message: "That terminal's screen doesn't show this question"
    },
    {
      name: 'has no readable screen',
      readScreen: () => ({ source: 'screen-unavailable', tail: MESSAGE.split('\n') }),
      reason: 'screen-unavailable',
      message: "That terminal's screen can't be read"
    },
    {
      name: 'fails its screen read',
      readScreen: () => {
        throw new Error('terminal_handle_stale')
      },
      reason: 'screen-unavailable',
      message: "That terminal's screen can't be read"
    },
    {
      name: 'holds a line someone left unsent',
      readScreen: () => ({
        source: 'screen',
        tail: [...MESSAGE.split('\n'), ...COMPOSER],
        draft: 'Also rename the second formati'
      }),
      reason: 'unsent-draft',
      message: 'There is unsent text in that terminal'
    }
  ])('sends nothing to a terminal that $name', async ({ readScreen, reason, message }) => {
    const h = setup()
    h.state.readScreen = readScreen
    await expect(h.settle()).rejects.toMatchObject({
      code: 'avatar_cannot_settle',
      message: expect.stringContaining(message),
      detail: { reason }
    })
    expect(h.sends()).toEqual([])
    expect(h.stores.inbox.get(h.item.id)).toMatchObject({
      state: 'direct',
      resolution: null,
      settledBy: null
    })
  })

  it('sends nothing when the question ends while its screen is being read', async () => {
    const h = setup()
    const { readScreen } = h.state
    h.state.readScreen = () => {
      h.state.row = null
      return readScreen()
    }
    await expect(h.settle()).rejects.toMatchObject({ code: 'avatar_state_changed' })
    expect(h.sends()).toEqual([])
  })

  it('does not treat an unacknowledged terminal submission as a settled answer', async () => {
    const h = setup()
    h.rpc.on('local', 'terminal.send', () => ({ send: { accepted: false } }))
    await expect(h.settle()).rejects.toMatchObject({ code: 'avatar_state_changed' })
    expect(h.stores.inbox.get(h.item.id)).toMatchObject({
      state: 'direct',
      resolution: null,
      settledBy: null
    })
    expect(h.stores.log.list()).toEqual([])
  })

  it('requires a confirmed question rule rather than a grant to answer ask cards', async () => {
    const h = setup()
    h.stores.rules.remove(h.rule.id)
    await expect(h.settle()).rejects.toMatchObject({ code: 'avatar_cannot_settle' })
    expect(h.rpc.mutations()).toEqual([])
    const actionRule = h.stores.rules.add(
      {
        text: 'Answer ask cards',
        kind: 'action',
        action: { verb: 'ask.answer', effect: 'allow' },
        coversKinds: null,
        scope: { kind: 'global', id: null }
      },
      'user'
    )
    expect(await h.settlement.settleRefusalOnHost(actionRule, h.item)).toBe('rule-does-not-cover')
  })

  it('requires explicit question coverage even when the confirmed rule has the same words', async () => {
    const h = setup()
    const ruleWithoutCoverage = h.stores.rules.add(
      {
        text: h.rule.text,
        kind: 'judgment',
        action: null,
        scope: { kind: 'global', id: null }
      },
      'user'
    )
    expect(h.stores.rules.get(ruleWithoutCoverage.id)?.coversKinds).toBeNull()
    expect(await h.settlement.settleRefusalOnHost(ruleWithoutCoverage, h.item)).toBe(
      'rule-does-not-cover'
    )
    expect(await h.settlement.settleRefusalOnHost(h.rule, h.item)).toBeNull()
    expect(h.rpc.mutations()).toEqual([])
  })

  it('does not deliver an earlier go-ahead to a replacement terminal', async () => {
    const h = setup()
    h.state.handle = 'term_replacement'
    await expect(h.settle()).rejects.toMatchObject({ code: 'avatar_cannot_settle' })
    expect(h.rpc.mutations()).toEqual([])
  })

  it('does not guess a remote question or a missing terminal handle', () => {
    const h = setup()
    expect(h.port.read({ ...h.item, hostId: 'runtime:older-host' })).toBeNull()
    h.state.handle = null
    expect(h.port.read(h.item)).toBeNull()
  })

  it('keeps a fresh terminal wait with the user when no avatar is present', () => {
    const h = setup('repo-1::/work/rename', false)
    expect(h.ledger.snapshot().filter((item) => item.counted)).toHaveLength(1)
    expect(h.deliver).not.toHaveBeenCalled()
    expect(h.wakes).toEqual([])
    expect(h.stores.inbox.listByState(['resolved'])).toMatchObject([
      { source: { kind: 'terminal-question', id: h.item.id } }
    ])
  })

  it('never answers a question whose final paragraph was truncated from its ledger context', async () => {
    const h = setup(
      'repo-1::/work/rename',
      true,
      `${'x'.repeat(4_001)}\n\nMay I delete every formation?`
    )
    expect(h.port.read(h.item)).toBeNull()
    expect(h.wakes).toEqual([])
    await expect(h.settle()).rejects.toMatchObject({
      detail: { reason: 'terminal-question-unavailable' }
    })
    expect(h.rpc.mutations()).toEqual([])
  })

  it('does not answer a terminal question without the version shown in its wake', async () => {
    const h = setup()
    await expect(
      h.settlement.settle({
        itemId: h.item.id,
        ruleId: h.rule.id,
        answer: { text: 'Yes' }
      })
    ).rejects.toMatchObject({ code: 'avatar_cannot_settle' })
    expect(h.rpc.mutations()).toEqual([])
  })
})
