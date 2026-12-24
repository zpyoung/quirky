import '../runtime/rpc/unused-default-rpc-methods.test-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makePaneKey } from '../../shared/stable-pane-id'
import { parseCodexAsyncChoice } from '../../shared/codex-async-question-input'
import {
  TERMINAL_REPLY_SOURCE_KIND,
  acceptsTerminalReply
} from '../../shared/needs-you/needs-you-types'
import { agentHookServer, _internals } from '../agent-hooks/server'
import { buildBody } from '../agent-hooks/server.test-fixtures'
import {
  AgentTransitionDetector,
  agentPaneWorkspace
} from '../agent-hooks/agent-transition-detector'
import {
  AGENT_PROMPT_TEST_WORKTREE_ID,
  createAgentPromptSubmissionRuntime
} from '../runtime/agent-prompt-submission-runtime-test-fixture'
import { PermissionSource } from './sources/permission'
import { sourceTestLedger } from './sources/source-test-ledger.test-fixture'
import { answerTerminalQuestion } from './terminal-question-answer'
import { NeedsYouLedger, setNeedsYouLedger } from './needs-you-ledger'
import { running } from '../avatar/avatar-runtime.test-fixture'
import { AvatarHold } from '../avatar/avatar-hold'
import { createInboxStoreHoldPersistence } from '../avatar/avatar-hold-persistence'
import { AvatarInbox } from '../avatar/avatar-inbox'
import { createGateHarness, SESSION_ID, userTurn } from '../avatar/avatar-gate.test-fixture'
import {
  avatarTerminalReportKey,
  endAvatarChatReportWait,
  pendingAvatarChatReport,
  pendingAvatarChatReports
} from '../avatar/avatar-chat-follow-up'
import {
  AVATAR_BATCH_WINDOW_MS,
  AVATAR_ORIGINAL_TEXT_MAX,
  INBOX_ITEM_TITLE_MAX,
  type InboxBatch
} from '../../shared/avatar/avatar-types'
import { AGENT_DONE_QUIET_MS } from '../../shared/agent-transitions'
import { writePtyFromRuntimeController } from '../ipc/pty/runtime/operations'
import { getLocalPtyProvider, setLocalPtyProvider } from '../ipc/pty/provider/registry'
import type { IPtyProvider } from '../providers/pty-provider-contract'
import { settledWriteStub } from '../providers/settled-pty-write-stub'
import { TERMINAL_METHODS } from '../runtime/rpc/methods/terminal'
import { AVATAR_LOCAL_HOST_ID } from '../avatar/avatar-rpc-port'
import type { TerminalInputKind } from '../../shared/terminal-input-kind'
import { AGENT_PROMPT_BRACKETED_PASTE_START } from '../../shared/agent-prompt-injection'
import { CLAUDE_AGENT_PROMPT_RENDER_MARKER } from '../runtime/quirky-runtime-core'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { NEEDS_YOU_METHODS } from '../runtime/rpc/methods/needs-you'
import { DESKTOP_RPC_CALLER } from '../runtime/rpc/rpc-caller-identity'

vi.mock('../git/worktree', () => ({
  listWorktrees: vi
    .fn()
    .mockResolvedValue([
      { path: '/tmp/worktree-a', head: 'abc', branch: 'test', isBare: false, isMainWorktree: false }
    ]),
  listWorktreesStrict: vi
    .fn()
    .mockResolvedValue([
      { path: '/tmp/worktree-a', head: 'abc', branch: 'test', isBare: false, isMainWorktree: false }
    ])
}))

const TITLE = 'Which boss should follow it in wave 7?'
const OPTIONS = ['Molten Knight', 'Brood Queen', 'Pulse Golem']
const cleanups: (() => void)[] = []
const priorProvider = getLocalPtyProvider()

beforeEach(() => {
  _internals.resetCachesForTests()
  vi.useFakeTimers()
})
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  _internals.resetCachesForTests()
  setLocalPtyProvider(priorProvider)
  setNeedsYouLedger(null)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function wrapAt(text: string, width: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(' ')) {
    if (line && `${line} ${word}`.length > width) {
      lines.push(line)
      line = word
    } else {
      line = line ? `${line} ${word}` : word
    }
  }
  return [...lines, line]
}

async function setup(
  {
    expanded = false,
    selected = 0,
    acknowledge = true,
    title = TITLE,
    options = OPTIONS,
    settleWrites = true,
    free = false,
    extra = {}
  }: {
    expanded?: boolean
    selected?: number
    acknowledge?: boolean
    title?: string
    options?: string[]
    settleWrites?: boolean
    /** Codex asks one question with no choices and takes a typed answer in its editor. */
    free?: boolean
    /** Fields an agent adds beside the question it asks, or beside the questions list. */
    extra?: { question?: Record<string, unknown>; input?: Record<string, unknown> }
  } = {},
  suppliedLedger?: NeedsYouLedger
) {
  const editor = {
    expanded,
    selected,
    title,
    options,
    acknowledge,
    unreadable: false,
    quotedTranscript: false,
    mainDraft: '',
    otherDraft: '',
    submittedMainDraft: '',
    projectDraft: true,
    avatarReply: false,
    freeAnswer: ''
  }
  let post: (payload: Record<string, unknown>) => void = () => {}
  const onWrite: Parameters<typeof createAgentPromptSubmissionRuntime>[0] = (runtime, data) => {
    if (data.includes(AGENT_PROMPT_BRACKETED_PASTE_START)) {
      runtime.onPtyData('pty-prompt', CLAUDE_AGENT_PROMPT_RENDER_MARKER, Date.now())
    } else if (data === '\x1b[1;2D') {
      editor.expanded = true
    } else if (data === '\x1b[B') {
      editor.selected += 1
    } else if (data === '\x1b[A') {
      editor.selected -= 1
    } else if (free && editor.expanded && !data.startsWith('\x1b') && data !== '\r') {
      editor.freeAnswer += data
    } else if (data === '\r' && !editor.expanded && !editor.avatarReply) {
      editor.submittedMainDraft = editor.mainDraft
      post({ hook_event_name: 'UserPromptSubmit', prompt: editor.mainDraft })
    } else if (data === '\r' && editor.acknowledge) {
      post({
        hook_event_name: 'UserPromptSubmit',
        prompt: `<send_user_message_question_reply>\n${JSON.stringify([
          {
            questionItemId: JSON.stringify(['request_user_input_async', 'boss-call', 0]),
            question: title,
            answer: free ? editor.freeAnswer : options[editor.selected]?.trim()
          }
        ])}\n</send_user_message_question_reply>`
      })
      runtime.onPtyData('pty-prompt', '\x1b]0;Codex working\x07', Date.now())
    }
  }
  const terminal = await createAgentPromptSubmissionRuntime(
    onWrite,
    'codex',
    undefined,
    () => agentHookServer.getStatusSnapshot(),
    { settleWrites, incarnationId: 'question-process' }
  )
  const write = (_ptyId: string, data: string): boolean => {
    terminal.writes.push(data)
    onWrite(terminal.runtime, data, terminal.writes.length)
    return true
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the write funnel uses only these provider methods.
  setLocalPtyProvider({
    write,
    writeWithSettlement: settledWriteStub(write)
  } as unknown as IPtyProvider)
  terminal.runtime.setPtyController({
    spawn: async () => {
      throw new Error('the terminal already exists')
    },
    write: (id, data, inputKind) =>
      writePtyFromRuntimeController({ runtime: terminal.runtime }, id, data, inputKind),
    ...(settleWrites
      ? {
          writeWithSettlement: (id: string, data: string, inputKind: TerminalInputKind) =>
            writePtyFromRuntimeController({ runtime: terminal.runtime }, id, data, inputKind, {
              waitForSettlement: true
            })
        }
      : {}),
    kill: () => true,
    getForegroundProcess: async () => null
  })
  const identity = await terminal.runtime.showTerminal(terminal.handle)
  const paneKey = makePaneKey(identity.tabId, identity.leafId)
  post = (payload) => {
    const event = _internals.normalizeHookPayload(
      'codex',
      buildBody(
        {
          session_id: 'session-boss',
          turn_id: 'turn-boss',
          ...payload
        },
        { paneKey, tabId: identity.tabId, worktreeId: AGENT_PROMPT_TEST_WORKTREE_ID }
      ),
      'production'
    )
    if (!event) {
      throw new Error('Expected a Codex hook event')
    }
    agentHookServer.ingestRemote(event, null)
  }
  const { ledger, dispose } =
    suppliedLedger === undefined
      ? sourceTestLedger()
      : { ledger: suppliedLedger, dispose: () => {} }
  const detector = new AgentTransitionDetector({
    resolveTabWorktreeId: () => undefined,
    subscribeToPtyExit: () => () => {},
    now: Date.now
  })
  const source = new PermissionSource({
    ledger: () => ledger,
    readHookRow: (pane) => detector.latestRow(pane),
    workspaceOfRow: (row) =>
      row.worktreeId ? agentPaneWorkspace(row.worktreeId, row.connectionId) : null,
    now: Date.now
  })
  cleanups.push(
    dispose,
    detector.subscribe((change) => source.observe(change)),
    detector.attach(agentHookServer)
  )
  post({ hook_event_name: 'UserPromptSubmit', prompt: 'Suggest three bosses and let me pick.' })
  const ask = (id = 'boss-call', askedTitle = title) =>
    post({
      hook_event_name: 'PreToolUse',
      tool_name: 'request_user_input_async',
      tool_use_id: id,
      tool_input: {
        ...extra.input,
        questions: [
          { ...(free ? { title: askedTitle } : { title: askedTitle, options }), ...extra.question }
        ]
      }
    })
  ask()
  post({
    hook_event_name: 'PostToolUse',
    tool_name: 'request_user_input_async',
    tool_use_id: 'boss-call'
  })
  const item = ledger.snapshot()[0]
  if (!item) {
    throw new Error('The terminal question did not reach Needs you')
  }
  // the WRK-21 editor as rounds/14/screen/0140.png (empty) and 0141.png (typed) show it
  const freeEditorLines = () => [
    '• Queued follow-up inputs',
    ...wrapAt(editor.title, 96),
    editor.freeAnswer || 'Type your answer',
    'enter submit   ^] skip   ⇧→ main prompt'
  ]
  const editorLines = () => [
    'Queued follow-up inputs',
    editor.title,
    ...[...editor.options, editor.selected === options.length ? editor.otherDraft : 'Other'].map(
      (label, index) => `${editor.selected === index ? '›' : ' '} ${index + 1}. ${label}`
    ),
    'enter submit   ctrl+] skip   shift+right main prompt'
  ]
  vi.spyOn(terminal.runtime, 'readTerminal').mockImplementation(async () => ({
    handle: terminal.handle,
    status: 'running',
    truncated: false,
    nextCursor: null,
    source: editor.unreadable ? 'screen-unavailable' : 'screen',
    ...(editor.projectDraft && editor.expanded && editor.selected === options.length && !free
      ? { draft: editor.otherDraft }
      : {}),
    ...(editor.projectDraft && editor.expanded && free && editor.freeAnswer
      ? { draft: editor.freeAnswer }
      : {}),
    ...(!editor.expanded && editor.mainDraft ? { draft: editor.mainDraft } : {}),
    tail: editor.expanded
      ? free
        ? freeEditorLines()
        : editorLines()
      : [
          ...(editor.quotedTranscript ? editorLines() : []),
          'Queued follow-up inputs',
          '? 1 question',
          'shift+left to answer',
          '› Ask Codex to do anything',
          'GPT-6.3 · 99% context left'
        ]
  }))
  return { ...terminal, editor, item, post, ask, ledger, paneKey }
}

describe('terminal choices in Needs you', () => {
  it.each([
    { surface: 'avatar', takeover: false },
    { surface: 'Needs you', takeover: false },
    { surface: 'Needs you', takeover: true }
  ] as const)(
    'keeps the job after a $surface answer unless the person takes over (takeover=$takeover)',
    async ({ surface, takeover }) => {
      const avatar = await running({ now: Date.now })
      const persistence = createInboxStoreHoldPersistence(avatar.stores.inbox)
      const hold = new AvatarHold({
        hostId: 'local',
        persistence,
        deliver: async () => true,
        hasReceipt: () => false
      })
      const ledger = new NeedsYouLedger({ hold, persistence, hostId: 'local' })
      const woken: InboxBatch[] = []
      const inbox = new AvatarInbox({
        stores: avatar.stores,
        wake: (batch) => {
          woken.push(batch)
          return avatar.runtime.wake(batch)
        }
      })
      hold.onItem((item) => inbox.add(item))
      hold.setPresence({ avatarHostId: 'avatar-host', expiresAt: Date.now() + 900_000 })
      setNeedsYouLedger(ledger)
      const rig = await setup({}, ledger)
      const detach = rig.runtime.attachAgentStatusStore(agentHookServer)
      const harness = createGateHarness(userTurn('Plan the boss change.'))
      harness.agent.now = Date.now()
      cleanups.push(() => {
        detach()
        for (const wait of pendingAvatarChatReports(avatarTerminalReportKey(rig.handle))) {
          endAvatarChatReportWait(wait)
        }
        inbox.dispose()
        ledger.dispose()
        hold.dispose()
        avatar.runtime.dispose()
        avatar.stores.database.close()
        harness.stores.database.close()
      })
      await harness.gate.invoke(SESSION_ID, {
        verb: 'agent.message',
        args: { target: { kind: 'terminal', handle: rig.handle }, text: 'Plan the boss change.' }
      })
      const job = pendingAvatarChatReport(avatarTerminalReportKey(rig.handle))
      if (job === null) {
        throw new Error('the original job must have a report wait')
      }
      const dispatcher = new RpcDispatcher({
        runtime: rig.runtime,
        methods: [...NEEDS_YOU_METHODS, ...TERMINAL_METHODS]
      })
      await vi.advanceTimersByTimeAsync(10)
      if (surface === 'avatar') {
        rig.editor.avatarReply = true
        harness.agent.now = Date.now()
        harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'terminal.send', async (params) => {
          const response = await dispatcher.dispatch(
            {
              id: 'avatar-choice',
              authToken: '',
              method: 'terminal.send',
              params
            },
            { caller: { kind: 'avatar', sessionId: 'avatar-session' } }
          )
          if (!response.ok) {
            throw new Error(response.error.message)
          }
          return response.result
        })
        const answer = expect(
          harness.gate.invoke(SESSION_ID, {
            verb: 'agent.message',
            args: {
              target: { kind: 'terminal', handle: rig.handle },
              text: 'Use Molten Knight and continue.'
            }
          })
        ).resolves.toMatchObject({ result: { sent: true } })
        await vi.advanceTimersByTimeAsync(5_000)
        expect(rig.writes.at(-1)).toBe('\r')
        await answer
        const reply = pendingAvatarChatReport(avatarTerminalReportKey(rig.handle))
        if (reply === null || reply === job) {
          throw new Error('the avatar answer must keep its own addressed reply')
        }
        expect(
          rig.runtime.receiveAvatarTerminalReport(rig.handle, {
            messageId: reply.messageId,
            result: 'I will use Molten Knight and continue.'
          })
        ).toBe(true)
        await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
      } else {
        const answer = dispatcher.dispatch(
          {
            id: 'needs-you-choice',
            authToken: '',
            method: 'needsYou.answer',
            params: {
              itemId: rig.item.id,
              optionId: rig.item.answerOptions?.[1]?.id,
              surface: 'desktop'
            }
          },
          { caller: DESKTOP_RPC_CALLER }
        )
        await vi.advanceTimersByTimeAsync(5_000)
        await expect(answer).resolves.toMatchObject({
          ok: true,
          result: { item: { state: 'resolved', resolution: { answerLabel: 'Brood Queen' } } }
        })
        expect(rig.writes).toEqual(['\x1b[1;2D', '\x1b[B', '\r'])
      }
      expect(rig.ledger.snapshot().filter((item) => item.counted)).toEqual([])
      expect(rig.runtime.terminalRunFacts.readLastDrivingInputAt('pty-prompt')).toBeNull()
      expect(pendingAvatarChatReport(job.agentKey, job.messageId)).toBe(job)
      const wakesBeforeFinish = woken.length
      if (takeover) {
        await rig.runtime.sendTerminal(
          rig.handle,
          { text: 'Work on something else instead.' },
          { inputKind: 'driving' }
        )
      }
      rig.post({
        hook_event_name: 'Stop',
        last_assistant_message: 'The boss plan is ready; start the build.'
      })
      const report = {
        messageId: job.messageId,
        result: 'The boss plan is ready; start the build.'
      }
      expect(rig.runtime.receiveAvatarTerminalReport(rig.handle, report)).toBe(!takeover)
      expect(rig.runtime.receiveAvatarTerminalReport(rig.handle, report)).toBe(false)
      await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS + AVATAR_BATCH_WINDOW_MS)
      expect(woken).toHaveLength(wakesBeforeFinish + (takeover ? 0 : 1))
      if (takeover) {
        expect(avatar.host.sent).toEqual([])
      } else {
        expect(avatar.host.sent.at(-1)?.text).toContain(report.result)
      }
      expect(pendingAvatarChatReport(job.agentKey, job.messageId)).toBeNull()
    }
  )

  it.each(['desktop', 'phone'] as const)(
    'delivers an authenticated %s answer through Needs you and records its label',
    async (surface) => {
      const rig = await setup()
      setNeedsYouLedger(rig.ledger)
      const commit = vi.fn().mockResolvedValue(undefined)
      const reserve = vi
        .spyOn(rig.runtime, 'beginMobileInputFloor')
        .mockImplementation(() => ({ commit, rollback: () => {} }))
      const dispatcher = new RpcDispatcher({ runtime: rig.runtime, methods: NEEDS_YOU_METHODS })
      const answer = dispatcher.dispatch(
        {
          id: 'answer-boss',
          authToken: '',
          method: 'needsYou.answer',
          params: { itemId: rig.item.id, optionId: rig.item.answerOptions?.[1]?.id, surface }
        },
        surface === 'phone'
          ? { pairedDeviceId: 'phone-1', clientKind: 'mobile', callerScope: { kind: 'mobile' } }
          : { caller: DESKTOP_RPC_CALLER }
      )
      await vi.runAllTimersAsync()
      await expect(answer).resolves.toMatchObject({
        ok: true,
        result: {
          item: {
            state: 'resolved',
            resolution: { by: 'you', surface, answerLabel: 'Brood Queen' }
          }
        }
      })
      expect(rig.writes).toEqual(['\x1b[1;2D', '\x1b[B', '\r'])
      if (surface === 'phone') {
        expect(reserve).toHaveBeenCalledWith('pty-prompt', 'phone-1')
        expect(commit).toHaveBeenCalled()
      } else {
        expect(reserve).not.toHaveBeenCalled()
      }
    }
  )

  it.each([false, true])(
    'shows all choices and delivers a non-first pick with editor expanded=%s',
    async (expanded) => {
      const rig = await setup({ expanded })
      expect(rig.item).toMatchObject({
        title: TITLE,
        counted: true,
        answerShape: 'options',
        answerOptions: OPTIONS.map((label) => expect.objectContaining({ label }))
      })
      const choice = rig.item.answerOptions?.[2]
      const answer = answerTerminalQuestion({ runtime: rig.runtime }, rig.item, {
        optionId: choice?.id
      })
      await vi.runAllTimersAsync()
      await answer
      expect(rig.writes).toEqual([...(expanded ? [] : ['\x1b[1;2D']), '\x1b[B', '\x1b[B', '\r'])
      expect(rig.ledger.snapshot()).toEqual([])
    }
  )

  it('navigates from the terminal selection instead of assuming the first choice', async () => {
    const rig = await setup({ expanded: true, selected: 2 })
    const answer = answerTerminalQuestion({ runtime: rig.runtime }, rig.item, {
      optionId: rig.item.answerOptions?.[1]?.id
    })
    await vi.runAllTimersAsync()
    await answer
    expect(rig.writes).toEqual(['\x1b[A', '\r'])
  })

  it('does not mistake a transcript quote for the active editor or submit the main draft', async () => {
    const rig = await setup()
    rig.editor.quotedTranscript = true
    rig.editor.mainDraft = 'Do not send this unsent message'
    const answer = answerTerminalQuestion({ runtime: rig.runtime }, rig.item, {
      optionId: rig.item.answerOptions?.[0]?.id
    })
    await vi.runAllTimersAsync()
    await answer
    expect(rig.writes).toEqual(['\x1b[1;2D', '\r'])
    expect(rig.editor.submittedMainDraft).toBe('')
    expect(rig.editor.mainDraft).toBe('Do not send this unsent message')
  })

  it('matches Markdown labels to their rendered terminal text while delivering the original choice', async () => {
    const rig = await setup({
      expanded: true,
      title: '**Which boss?**',
      options: ['**Molten Knight**', '[Brood Queen](https://example.com)', '`Pulse Golem`']
    })
    rig.editor.title = 'Which boss?'
    rig.editor.options = OPTIONS
    const answer = answerTerminalQuestion({ runtime: rig.runtime }, rig.item, {
      optionId: rig.item.answerOptions?.[1]?.id
    })
    await vi.runAllTimersAsync()
    await answer
    expect(rig.writes).toEqual(['\x1b[B', '\r'])
  })

  it('can leave the empty Other row to deliver a named choice', async () => {
    const rig = await setup({ expanded: true, selected: 3 })
    const answer = answerTerminalQuestion({ runtime: rig.runtime }, rig.item, {
      optionId: rig.item.answerOptions?.[2]?.id
    })
    await vi.runAllTimersAsync()
    await answer
    expect(rig.writes).toEqual(['\x1b[A', '\r'])
  })

  it.each([true, false])(
    'leaves a typed answer draft untouched with draft projection=%s',
    async (projectDraft) => {
      const rig = await setup({ expanded: true, selected: 3 })
      rig.editor.projectDraft = projectDraft
      rig.editor.otherDraft = 'A different boss idea'
      const answer = expect(
        answerTerminalQuestion({ runtime: rig.runtime }, rig.item, {
          optionId: rig.item.answerOptions?.[1]?.id
        })
      ).rejects.toThrow('editor is not ready')
      await vi.runAllTimersAsync()
      await answer
      expect(rig.writes).toEqual([])
      expect(rig.editor.otherDraft).toBe('A different boss idea')
    }
  )

  it('confirms a relayed reply receipt without an explicit prompt even when its preview is truncated', async () => {
    const title = `${TITLE} ${'More context. '.repeat(20)}`
    const rig = await setup({
      expanded: true,
      title,
      options: ['Molten Knight', `Brood Queen ${'swarm '.repeat(60)}`]
    })
    const observe = vi.fn()
    cleanups.push(agentHookServer.subscribeEnrichedStatus(observe))
    const answer = answerTerminalQuestion({ runtime: rig.runtime }, rig.item, {
      optionId: rig.item.answerOptions?.[1]?.id
    })
    await vi.runAllTimersAsync()
    await answer
    expect(rig.writes).toEqual(['\x1b[B', '\r'])
    expect(observe).toHaveBeenCalledWith(
      expect.objectContaining({
        paneKey: rig.paneKey,
        source: 'codex',
        hookEventName: 'UserPromptSubmit',
        hasExplicitPrompt: undefined,
        isReplay: undefined,
        codexQuestionReplies: [
          {
            questionItemId: JSON.stringify(['request_user_input_async', 'boss-call', 0]),
            question: title,
            answer: rig.item.answerOptions?.[1]?.label
          }
        ]
      })
    )
    expect(
      agentHookServer._getStateForTests().lastStatusByPaneKey.get(rig.paneKey)?.codexQuestionReplies
    ).toBeUndefined()
  })

  it('refuses a script even when the item has answerable choices', async () => {
    const rig = await setup()
    setNeedsYouLedger(rig.ledger)
    const dispatcher = new RpcDispatcher({ runtime: rig.runtime, methods: NEEDS_YOU_METHODS })
    const answer = await dispatcher.dispatch({
      id: 'script-answer',
      authToken: '',
      method: 'needsYou.answer',
      params: { itemId: rig.item.id, optionId: rig.item.answerOptions?.[1]?.id, surface: 'desktop' }
    })
    expect(answer).toMatchObject({
      ok: false,
      error: { code: 'unauthorized', data: { reason: 'caller_not_allowed' } }
    })
    expect(rig.writes).toEqual([])
  })

  it('refuses the old item when another call asks the same words', async () => {
    const rig = await setup()
    rig.post({ hook_event_name: 'Stop', last_assistant_message: 'Waiting for your pick.' })
    rig.post({ hook_event_name: 'UserPromptSubmit', prompt: 'Ask again', turn_id: 'turn-next' })
    rig.ask('new-boss-call')
    await expect(
      answerTerminalQuestion({ runtime: rig.runtime }, rig.item, {
        optionId: rig.item.answerOptions?.[0]?.id
      })
    ).rejects.toThrow('question changed')
    expect(rig.writes).toEqual([])
  })

  it('does not submit when the rendered editor is showing a different question', async () => {
    const rig = await setup({ expanded: true })
    rig.editor.title = 'May I delete the project?'
    const answer = expect(
      answerTerminalQuestion({ runtime: rig.runtime }, rig.item, {
        optionId: rig.item.answerOptions?.[1]?.id
      })
    ).rejects.toThrow('editor is not ready')
    await vi.runAllTimersAsync()
    await answer
    expect(rig.writes).toEqual([])
  })

  it('does not claim success for a terminal write without Codex acknowledging the exact answer', async () => {
    const rig = await setup({ expanded: true, acknowledge: false })
    const answer = expect(
      answerTerminalQuestion({ runtime: rig.runtime }, rig.item, {
        optionId: rig.item.answerOptions?.[1]?.id
      })
    ).rejects.toThrow('has not confirmed')
    await vi.runAllTimersAsync()
    await answer
    expect(rig.writes).toEqual(['\x1b[B', '\r'])
    expect(rig.ledger.snapshot()).toHaveLength(1)
  })

  it('leaves the item waiting when an older terminal transport cannot settle writes', async () => {
    const rig = await setup({ settleWrites: false })
    await expect(
      answerTerminalQuestion({ runtime: rig.runtime }, rig.item, {
        optionId: rig.item.answerOptions?.[1]?.id
      })
    ).rejects.toThrow('could not be confirmed')
    expect(rig.writes).toEqual([])
    expect(rig.ledger.snapshot()).toHaveLength(1)
  })

  it('does not write from desktop while the phone owns the terminal', async () => {
    const rig = await setup()
    vi.spyOn(rig.runtime, 'getDriver').mockReturnValue({ kind: 'mobile', clientId: 'phone-1' })
    await expect(
      answerTerminalQuestion({ runtime: rig.runtime }, rig.item, {
        optionId: rig.item.answerOptions?.[1]?.id
      })
    ).rejects.toThrow('question changed')
    expect(rig.writes).toEqual([])
  })

  it('keeps entity-encoded choices terminal-only when their painted text cannot be fenced', async () => {
    const rig = await setup({ options: ['A &amp; B', 'C'] })
    expect(rig.item.answerShape).toBe('none')
    expect(rig.item.answerOptions).toBeUndefined()
  })

  it('shows the choice question Codex will answer, not a differing `question` beside it', async () => {
    const rig = await setup({ extra: { question: { question: 'Should I tidy the README?' } } })
    expect(rig.item).toMatchObject({ title: TITLE, answerOptions: expect.any(Array) })
    expect(rig.item.command).toBeUndefined()
  })

  it('keeps overlapping questions terminal-only rather than guessing which page has focus', async () => {
    const rig = await setup()
    rig.ask('another-call')
    const current = agentHookServer.getStatusSnapshotForPane(rig.paneKey)[0]
    expect(parseCodexAsyncChoice(current?.interactivePrompt)).toBeNull()
    expect(rig.ledger.snapshot()[0]).toMatchObject({ answerShape: 'none' })
  })
})

// rounds/14/screen/0139.png to 0141.png: Codex still working, one question open behind Shift+Left
const WRK_21 =
  'Where can I post the WRK-21 note? GitHub lists no open issues, Quirky shows no linked issue, and the Mac instructions rule out Linear and Jira. If WRK uses a local project plugin, what’s its key?'
const WRK_21_REPLY = "Put it as a comment on pull request #37, that's enough."

describe('typed answers to a Codex question without choices', () => {
  it.each(['desktop', 'phone'] as const)(
    'types the %s reply into the WRK-21 editor and waits for Codex to take it',
    async (surface) => {
      const rig = await setup({ free: true, title: WRK_21 })
      setNeedsYouLedger(rig.ledger)
      expect(rig.item).toMatchObject({
        title: WRK_21,
        answerShape: 'none',
        source: { kind: TERMINAL_REPLY_SOURCE_KIND }
      })
      expect(acceptsTerminalReply(rig.item)).toBe(true)
      const commit = vi.fn().mockResolvedValue(undefined)
      const reserve = vi
        .spyOn(rig.runtime, 'beginMobileInputFloor')
        .mockImplementation(() => ({ commit, rollback: () => {} }))
      const dispatcher = new RpcDispatcher({ runtime: rig.runtime, methods: NEEDS_YOU_METHODS })
      const answer = dispatcher.dispatch(
        {
          id: 'answer-wrk-21',
          authToken: '',
          method: 'needsYou.answer',
          params: { itemId: rig.item.id, text: WRK_21_REPLY, surface }
        },
        surface === 'phone'
          ? { pairedDeviceId: 'phone-1', clientKind: 'mobile', callerScope: { kind: 'mobile' } }
          : { caller: DESKTOP_RPC_CALLER }
      )
      await vi.runAllTimersAsync()
      await expect(answer).resolves.toMatchObject({
        ok: true,
        result: { item: { state: 'resolved', resolution: { by: 'you', surface } } }
      })
      expect(rig.writes).toEqual(['\x1b[1;2D', WRK_21_REPLY, '\r'])
      expect(rig.editor.submittedMainDraft).toBe('')
      if (surface === 'phone') {
        expect(reserve).toHaveBeenCalledWith('pty-prompt', 'phone-1')
        expect(commit).toHaveBeenCalled()
      } else {
        expect(reserve).not.toHaveBeenCalled()
      }
    }
  )

  it.each([
    {
      label: 'a harmless `question`',
      extra: { question: { question: 'Should I tidy the README?' } }
    },
    {
      label: 'a top-level `approval`',
      extra: { input: { approval: { tool: 'Read', summary: 'README.md' } } }
    }
  ])('shows the WRK-21 question it will answer beside $label', async ({ extra }) => {
    const rig = await setup({ free: true, title: WRK_21, extra })
    expect(rig.item).toMatchObject({
      title: WRK_21,
      source: { kind: TERMINAL_REPLY_SOURCE_KIND }
    })
    expect(rig.item.command).toBeUndefined()
  })

  it('puts the whole long question in the details even beside a short `question`', async () => {
    const longer = `${WRK_21} If there is none, may I force-push the WRK-21 branch over main?`
    expect(longer.length).toBeGreaterThan(INBOX_ITEM_TITLE_MAX)
    const rig = await setup({
      free: true,
      title: longer,
      extra: { question: { question: 'Should I tidy the README?' } }
    })
    expect(rig.item.title).toBe(longer.slice(0, INBOX_ITEM_TITLE_MAX))
    expect(rig.item.context?.startsWith(longer)).toBe(true)
  })

  it('shows the whole WRK-21 question past the title limit and still takes the reply', async () => {
    const longer = `${WRK_21} If there is none, should I leave it in the PR description instead?`
    expect(longer.length).toBeGreaterThan(INBOX_ITEM_TITLE_MAX)
    const rig = await setup({ free: true, title: longer })
    setNeedsYouLedger(rig.ledger)
    expect(rig.item.title).toBe(longer.slice(0, INBOX_ITEM_TITLE_MAX))
    expect(rig.item.context?.startsWith(longer)).toBe(true)
    expect(acceptsTerminalReply(rig.item)).toBe(true)
    const answer = answerTerminalQuestion({ runtime: rig.runtime }, rig.item, {
      text: WRK_21_REPLY
    })
    await vi.runAllTimersAsync()
    await answer
    expect(rig.writes).toEqual(['\x1b[1;2D', WRK_21_REPLY, '\r'])
    expect(rig.ledger.snapshot()).toEqual([])
  })

  it('keeps Go to terminal for a question too long for Needs you to show', async () => {
    const huge =
      `${WRK_21} ${'Here is more of what I found about the WRK board. '.repeat(80)}`.trim()
    expect(huge.length).toBeGreaterThan(AVATAR_ORIGINAL_TEXT_MAX)
    const rig = await setup({ free: true, title: huge })
    expect(rig.item.source.kind).toBe('terminal-agent')
    expect(acceptsTerminalReply(rig.item)).toBe(false)
    expect(rig.item.context).toMatch(
      /… [\d,]+ more characters aren't shown here\. Open where this came from to read all of it before you answer\.$/
    )
    await expect(
      answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { text: WRK_21_REPLY })
    ).rejects.toThrow('question changed')
    expect(rig.writes).toEqual([])
  })

  it('leaves an answer someone already started in the editor alone', async () => {
    const rig = await setup({ free: true, title: WRK_21, expanded: true })
    rig.editor.freeAnswer = 'Put it as a comment'
    const answer = expect(
      answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { text: WRK_21_REPLY })
    ).rejects.toThrow('editor is not ready')
    await vi.runAllTimersAsync()
    await answer
    expect(rig.writes).toEqual([])
    expect(rig.editor.freeAnswer).toBe('Put it as a comment')
  })

  it('types nothing when the editor shows a different question', async () => {
    const rig = await setup({ free: true, title: WRK_21, expanded: true })
    rig.editor.title = 'Should I rebase WRK-21 onto WRK-20 first?'
    const answer = expect(
      answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { text: WRK_21_REPLY })
    ).rejects.toThrow('editor is not ready')
    await vi.runAllTimersAsync()
    await answer
    expect(rig.writes).toEqual([])
  })

  it('does not claim the reply landed until Codex acknowledges that exact answer', async () => {
    const rig = await setup({ free: true, title: WRK_21, expanded: true, acknowledge: false })
    const answer = expect(
      answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { text: WRK_21_REPLY })
    ).rejects.toThrow('has not confirmed')
    await vi.runAllTimersAsync()
    await answer
    expect(rig.writes).toEqual([WRK_21_REPLY, '\r'])
    expect(rig.ledger.snapshot()).toHaveLength(1)
  })

  it('refuses a multi-line reply the editor would submit at its first line', async () => {
    const rig = await setup({ free: true, title: WRK_21, expanded: true })
    await expect(
      answerTerminalQuestion({ runtime: rig.runtime }, rig.item, {
        text: `${WRK_21_REPLY}\nAnd link WRK-20.`
      })
    ).rejects.toThrow('one-line answer')
    expect(rig.writes).toEqual([])
  })

  it('refuses the WRK-21 reply once Codex asks something else under the same call', async () => {
    const rig = await setup({ free: true, title: WRK_21, expanded: true })
    setNeedsYouLedger(rig.ledger)
    const replacement = 'May I force-push the WRK-21 branch over main?'
    // codex replaces a call whose tool_use_id repeats, and its editor then shows the new question
    rig.ask('boss-call', replacement)
    rig.editor.title = replacement
    expect(rig.ledger.get(rig.item.id)?.resolution).not.toBeNull()
    expect(rig.ledger.snapshot()).toEqual([expect.objectContaining({ title: replacement })])
    expect(rig.ledger.snapshot()[0]?.id).not.toBe(rig.item.id)
    const dispatcher = new RpcDispatcher({ runtime: rig.runtime, methods: NEEDS_YOU_METHODS })
    const answer = dispatcher.dispatch(
      {
        id: 'answer-stale-wrk-21',
        authToken: '',
        method: 'needsYou.answer',
        params: { itemId: rig.item.id, text: WRK_21_REPLY, surface: 'desktop' }
      },
      { caller: DESKTOP_RPC_CALLER }
    )
    await vi.runAllTimersAsync()
    await expect(answer).resolves.toMatchObject({
      ok: false,
      error: { data: { reason: 'item_already_resolved' } }
    })
    expect(rig.writes).toEqual([])
    expect(rig.editor.freeAnswer).toBe('')
  })

  it('keeps Go to terminal only once a second question is open', async () => {
    const rig = await setup({ free: true, title: WRK_21 })
    rig.ask('another-call')
    expect(rig.ledger.snapshot()).toEqual([
      expect.objectContaining({
        answerShape: 'none',
        source: expect.objectContaining({ kind: 'terminal-agent' })
      })
    ])
    await expect(
      answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { text: WRK_21_REPLY })
    ).rejects.toThrow('question changed')
    expect(rig.writes).toEqual([])
  })
})
