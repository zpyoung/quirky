import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session-journal-types'
import type { JsonlRpcRecord } from '../jsonl-rpc/peer'
import type { StructuredAgentSessionCommandRun } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import { HarnessSession } from './harness-bridge/harness-session'
import {
  closePiRpcAdapterFixtures,
  feed,
  recordedFrames,
  send,
  sessionId,
  setup
} from './rpc-session-adapter.test-fixture'

afterEach(async () => {
  vi.restoreAllMocks()
  await closePiRpcAdapterFixtures()
})

const RACE = 'pi-bolt-1.5.0-self-start-race'
const SESSION = 'pi-bolt-1.5.0-session'

/** A recording without its opening `get_state` reply, which the fixture answers itself. */
const recording = (name: string) => recordedFrames(name).slice(1)
const role = (frame: JsonlRpcRecord) =>
  typeof frame.message === 'object' && frame.message !== null && 'role' in frame.message
    ? frame.message.role
    : undefined
const indexOfMessage = (frames: JsonlRpcRecord[], wanted: string, after = 0) =>
  frames.findIndex(
    (frame, index) => index >= after && frame.type === 'message_end' && role(frame) === wanted
  )
const accepted = (h: Awaited<ReturnType<typeof setup>>) =>
  h.settled.mock.calls.flatMap(([event]) =>
    event.outcome.state === 'accepted' ? [event.clientMessageId] : []
  )

describe('Pi-Bolt self-started turns, replayed', () => {
  // The send lands before the unasked run starts, or while it is already running.
  it.each(['before the run starts', 'during the run'])(
    'splits the run for a send written %s',
    async (when) => {
      const h = await setup()
      const frames = recording(RACE)
      const custom = indexOfMessage(frames, 'custom')
      const agentStart = frames.findLastIndex(
        (frame, index) => index < custom && frame.type === 'agent_start'
      )
      const mine = indexOfMessage(frames, 'user', custom)
      const cut = when === 'during the run' ? custom + 1 : agentStart
      await send(h.adapter, 'send-1', 'please use tool')
      await feed(h.connection, frames.slice(0, cut))
      await send(h.adapter, 'send-2', 'MINE')
      await feed(h.connection, frames.slice(cut, mine))
      expect(accepted(h)).toEqual(['send-1'])
      expect((await h.rig.turns()).at(-1)).toMatchObject({ state: 'running', startedBy: 'agent' })

      await feed(h.connection, frames.slice(mine))
      expect(accepted(h)).toEqual(['send-1', 'send-2'])
      const turns = await h.rig.turns()
      expect(turns.map((turn) => [turn.state, turn.startedBy])).toEqual([
        ['completed', undefined],
        ['completed', 'agent'],
        ['completed', undefined]
      ])
      expect(turns.map((turn) => turn.userItemId).filter((_, index) => index !== 1)).toEqual([
        agentJournalSubmissionKey('send-1'),
        agentJournalSubmissionKey('send-2')
      ])
      expect(turns[1]?.userItemId).not.toBe(agentJournalSubmissionKey('send-2'))
      expect(h.connection.closed).toBe(false)
    }
  )

  it('moves the run to the person’s turn for the extension too', async () => {
    const turns: (string | null)[] = []
    let readBoundary: Parameters<HarnessSession['opened']>[2] | undefined
    const harness: Partial<HarnessSession> = {
      launchAdditions: () => ({ args: [], env: {} }),
      opened: (_file, _notes, read) => (readBoundary = read),
      runStarted: (turnId) => turns.push(turnId),
      runContinuesIn: (turnId) => turns.push(turnId),
      toolReported: () => {},
      close: () => {},
      chatEnded: () => {}
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these are the members a session calls.
    vi.spyOn(HarnessSession, 'prepare').mockResolvedValue(harness as HarnessSession)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the replaced `prepare` reads it.
    const extension = {} as never
    const h = await setup({}, undefined, {
      harness: extension,
      resolveLaunch: async () => ({
        command: '/host/bin/pi',
        cwd: '/host/folder',
        fullAccess: true,
        previous: null,
        harness: extension
      })
    })
    const frames = recording(RACE)
    const custom = indexOfMessage(frames, 'custom')
    const mine = indexOfMessage(frames, 'user', custom)
    await send(h.adapter, 'send-1', 'please use tool')
    await feed(h.connection, frames.slice(0, custom + 1))
    await send(h.adapter, 'send-2', 'MINE')
    await feed(h.connection, frames.slice(custom + 1, mine + 1))

    const stored = (await h.rig.turns()).map(({ turnId }) => turnId)
    expect(stored).toHaveLength(3)
    expect(turns).toEqual(stored)
    await expect(readBoundary?.()).resolves.toMatchObject({ turnId: stored[2] })
  })

  it('labels only the run nobody asked for and keeps each extension value once', async () => {
    const h = await setup()
    const frames = recording(SESSION)
    const prompts = frames.flatMap((frame, index) =>
      frame.type === 'response' && frame.command === 'prompt' ? [index] : []
    )
    await send(h.adapter, 'send-1', 'please use tool')
    await feed(h.connection, frames.slice(0, prompts[1]))
    await send(h.adapter, 'send-2', 'slow one')
    await feed(h.connection, frames.slice(prompts[1]))

    expect(accepted(h)).toEqual(['send-1', 'send-2'])
    expect((await h.rig.turns()).map((turn) => turn.startedBy)).toEqual([
      undefined,
      'agent',
      undefined
    ])
    const rows = await h.rig.rows()
    const data = rows.flatMap((row) =>
      row.body.kind === 'agent-data' ? [{ ...row.body, scope: row.turnScope }] : []
    )
    expect(data.map((row) => [row.key, row.format]).sort()).toEqual([
      ['message:probe-bg:latest', 'json'],
      ['notice:latest', 'json'],
      ['status:todo', 'text'],
      ['tool:c1', 'json'],
      ['widget:probe', 'lines']
    ])
    expect(data.every((row) => row.scope?.kind === AGENT_JOURNAL_THREAD_SCOPE.kind)).toBe(true)
    const value = (key: string) => data.find((row) => row.key === key)?.payload.head ?? ''
    expect(value('status:todo')).toBe('1 of 2 done')
    expect(value('widget:probe')).toBe('line one\nline two')
    expect(JSON.parse(value('notice:latest'))).toEqual({
      message: 'hello from probe',
      type: 'info'
    })
    expect(JSON.parse(value('tool:c1'))).toEqual({ tasks: [{ id: 1, done: true }] })
    expect(JSON.parse(value('message:probe-bg:latest'))).toEqual({
      content: 'background work finished',
      details: { taskId: 't1' }
    })
  })
})

/** Delivers frames back to back, so no idle check can answer between two of them. */
async function burst(
  h: Awaited<ReturnType<typeof setup>>,
  frames: readonly JsonlRpcRecord[]
): Promise<void> {
  for (const frame of frames) {
    h.connection.receive(frame)
  }
  await new Promise<void>((resolve) => setImmediate(resolve))
}

describe('Pi turn ownership', () => {
  const agentStart = { type: 'agent_start' }
  const user = { type: 'message_end', message: { role: 'user', content: 'from an extension' } }
  const note = {
    type: 'message_end',
    message: { role: 'custom', customType: 'note', content: 'x' }
  }
  const dialog = { type: 'extension_ui_request', id: 'd1', method: 'confirm', title: 'Run?' }
  const approval = async (h: Awaited<ReturnType<typeof setup>>) =>
    (await h.rig.rows()).find((row) => row.body.kind === 'approval')
  const reply = (disposition: string) => ({
    type: 'response',
    command: 'prompt',
    success: true,
    data: { disposition }
  })

  it('calls a run the agent’s own when an extension’s user message opens it', async () => {
    const h = await setup()
    await feed(h.connection, [agentStart])
    expect((await h.rig.turns())[0]?.startedBy).toBeUndefined()
    await feed(h.connection, [user, { type: 'agent_settled' }])
    expect((await h.rig.turns())[0]).toMatchObject({ state: 'completed', startedBy: 'agent' })
    expect(h.connection.closed).toBe(false)
  })

  it('keeps a dialog answerable across the split and refuses a command while the agent works', async () => {
    const h = await setup()
    await feed(h.connection, [agentStart, note])
    const command: StructuredAgentSessionCommandRun = {
      clientMessageId: 'compact',
      turnId: 'compact-turn',
      identity: { provider: 'quirky', clientMessageId: 'compact' },
      resultIdentity: { provider: 'quirky', clientMessageId: 'compact-result' },
      running: { kind: 'turn', turnId: 'compact-turn', state: 'running' }
    }
    await expect(h.adapter.compact({ sessionId, fence: 7, command })).rejects.toThrow(
      'still working'
    )
    h.connection.receive(dialog)
    await send(h.adapter, 'send-1')
    await feed(h.connection, [user])
    expect(h.connection.sent.filter((frame) => frame.type === 'extension_ui_response')).toEqual([])
    expect(await h.rig.turns()).toHaveLength(2)
    const asked = await approval(h)
    expect(asked?.body).toMatchObject({ resolution: { state: 'pending' } })

    const commit = vi.fn(async () => {})
    await h.adapter.answerPrompt({
      sessionId,
      fence: 7,
      itemId: asked?.itemId ?? '',
      kind: 'approval',
      response: { kind: 'option', optionId: 'yes' },
      commit
    })
    expect(commit).toHaveBeenCalledOnce()
    expect(h.connection.sent).toContainEqual({
      type: 'extension_ui_response',
      id: 'd1',
      confirmed: true
    })
  })

  it.each([
    ['the run that took the split ends', { type: 'agent_settled' }],
    ['the child exits', null]
  ])('cancels a dialog carried across the split when %s', async (_when, end) => {
    const h = await setup()
    await feed(h.connection, [agentStart, note])
    h.connection.receive(dialog)
    await send(h.adapter, 'send-1')
    await feed(h.connection, [user])
    expect((await approval(h))?.body).toMatchObject({ resolution: { state: 'pending' } })
    if (end) {
      await feed(h.connection, [end])
    } else {
      h.connection.exit()
      await h.adapter.drainObservedExits()
    }
    expect((await approval(h))?.body).toMatchObject({ resolution: { state: 'cancelled' } })
  })

  it('cancels a dialog carried across the split on Stop', async () => {
    const h = await setup()
    await feed(h.connection, [agentStart, note])
    h.connection.receive(dialog)
    await send(h.adapter, 'send-1')
    await feed(h.connection, [user])
    await h.adapter.cancelTurn({ sessionId, fence: 7 })
    expect((await approval(h))?.body).toMatchObject({ resolution: { state: 'cancelled' } })
    expect(h.connection.sent).toContainEqual({
      type: 'extension_ui_response',
      id: 'd1',
      cancelled: true
    })
  })

  it('accepts a handled command without giving it the agent’s turn', async () => {
    const h = await setup()
    h.connection.requestOverride = (command) =>
      command === 'get_state'
        ? Promise.resolve({ sessionFile: '/s.jsonl', isStreaming: true, isCompacting: false })
        : undefined
    await feed(h.connection, [agentStart, note])
    await send(h.adapter, 'send-1', '/status')
    await feed(h.connection, [reply('handled')])
    expect(accepted(h)).toEqual(['send-1'])
    const [turn] = await h.rig.turns()
    expect(turn).toMatchObject({ state: 'running', startedBy: 'agent' })
    expect(turn?.userItemId).not.toBe(agentJournalSubmissionKey('send-1'))
  })

  it('says that only a command answered a message, until its command starts a run', async () => {
    const h = await setup()
    let isStreaming = false
    h.connection.requestOverride = (command) =>
      command === 'get_state'
        ? Promise.resolve({ sessionFile: '/s.jsonl', isStreaming, isCompacting: false })
        : undefined
    await send(h.adapter, 'send-1', '/status')
    await burst(h, [reply('handled')])
    isStreaming = true
    await send(h.adapter, 'send-2', '/review')
    await burst(h, [reply('handled')])
    const ofCommand = (id: string) => ({
      userItemId: agentJournalSubmissionKey(id),
      commandOnly: true
    })
    expect(await h.rig.turns()).toMatchObject([
      { state: 'completed', ...ofCommand('send-1') },
      { state: 'running', ...ofCommand('send-2') }
    ])

    isStreaming = false
    await feed(h.connection, [agentStart, user, { type: 'agent_settled' }])
    const turns = await h.rig.turns()
    expect(turns).toHaveLength(2)
    expect(turns[1]).toMatchObject({
      state: 'completed',
      userItemId: agentJournalSubmissionKey('send-2')
    })
    expect(turns[1]?.commandOnly).toBeUndefined()
  })

  it('keeps a run of the agent’s own apart from one that settled just before it', async () => {
    const h = await setup()
    const frames = recording(SESSION)
    const prompts = frames.flatMap((frame, index) =>
      frame.type === 'response' && frame.command === 'prompt' ? [index] : []
    )
    await send(h.adapter, 'send-1', 'please use tool')
    await burst(h, frames.slice(0, prompts[1]))
    await send(h.adapter, 'send-2', 'slow one')
    await burst(h, frames.slice(prompts[1]))

    expect(accepted(h)).toEqual(['send-1', 'send-2'])
    expect((await h.rig.turns()).map((turn) => [turn.state, turn.startedBy])).toEqual([
      ['completed', undefined],
      ['completed', 'agent'],
      ['completed', undefined]
    ])
  })

  it('drops a malformed extension message and says so, without ending the session', async () => {
    const logger = { warn: vi.fn(), error: vi.fn() }
    const h = await setup({}, undefined, { logger })
    const malformed = { role: 'custom', customType: 'note', content: 42 }
    await feed(h.connection, [
      agentStart,
      { type: 'message_start', message: malformed },
      { type: 'message_end', message: malformed },
      { type: 'agent_settled' }
    ])
    expect((await h.rig.turns())[0]).toMatchObject({ state: 'completed' })
    expect(h.connection.closed).toBe(false)
    expect(logger.error).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      'Dropped a malformed custom message from an extension',
      expect.objectContaining({ sessionId })
    )
  })

  it('ignores editor text without answering it', async () => {
    const h = await setup()
    h.connection.receive({
      type: 'extension_ui_request',
      id: 'e1',
      method: 'set_editor_text',
      text: 'draft'
    })
    expect(h.connection.sent).toEqual([])
  })
})
