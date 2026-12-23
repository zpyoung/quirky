import '../runtime/rpc/unused-default-rpc-methods.test-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makePaneKey } from '../../shared/stable-pane-id'
import { parseCodexAsyncChoice } from '../../shared/codex-async-question-input'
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
import { setNeedsYouLedger } from './needs-you-ledger'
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

beforeEach(() => {
  _internals.resetCachesForTests()
  vi.useFakeTimers()
})
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  _internals.resetCachesForTests()
  setNeedsYouLedger(null)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function setup({
  expanded = false,
  selected = 0,
  acknowledge = true,
  title = TITLE,
  options = OPTIONS,
  settleWrites = true
} = {}) {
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
    projectDraft: true
  }
  let post: (payload: Record<string, unknown>) => void = () => {}
  const terminal = await createAgentPromptSubmissionRuntime(
    (_runtime, data) => {
      if (data === '\x1b[1;2D') {
        editor.expanded = true
      } else if (data === '\x1b[B') {
        editor.selected += 1
      } else if (data === '\x1b[A') {
        editor.selected -= 1
      } else if (data === '\r' && !editor.expanded) {
        editor.submittedMainDraft = editor.mainDraft
      } else if (data === '\r' && editor.acknowledge) {
        post({
          hook_event_name: 'UserPromptSubmit',
          prompt: `<send_user_message_question_reply>\n${JSON.stringify([
            {
              questionItemId: JSON.stringify(['request_user_input_async', 'boss-call', 0]),
              question: title,
              answer: options[editor.selected]?.trim()
            }
          ])}\n</send_user_message_question_reply>`
        })
      }
    },
    'codex',
    undefined,
    undefined,
    { settleWrites }
  )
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
  const { ledger, dispose } = sourceTestLedger()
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
  const ask = (id = 'boss-call') =>
    post({
      hook_event_name: 'PreToolUse',
      tool_name: 'request_user_input_async',
      tool_use_id: id,
      tool_input: { questions: [{ title, options }] }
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
    ...(editor.projectDraft && editor.expanded && editor.selected === options.length
      ? { draft: editor.otherDraft }
      : {}),
    ...(!editor.expanded && editor.mainDraft ? { draft: editor.mainDraft } : {}),
    tail: editor.expanded
      ? editorLines()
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

  it('uses the complete reply receipt even when its prompt preview is truncated', async () => {
    const rig = await setup({
      expanded: true,
      title: `${TITLE} ${'More context. '.repeat(20)}`,
      options: ['Molten Knight', `Brood Queen ${'swarm '.repeat(60)}`]
    })
    const answer = answerTerminalQuestion({ runtime: rig.runtime }, rig.item, {
      optionId: rig.item.answerOptions?.[1]?.id
    })
    await vi.runAllTimersAsync()
    await answer
    expect(rig.writes).toEqual(['\x1b[B', '\r'])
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

  it('keeps overlapping questions terminal-only rather than guessing which page has focus', async () => {
    const rig = await setup()
    rig.ask('another-call')
    const current = agentHookServer.getStatusSnapshotForPane(rig.paneKey)[0]
    expect(parseCodexAsyncChoice(current?.interactivePrompt)).toBeNull()
    expect(rig.ledger.snapshot()[0]).toMatchObject({ answerShape: 'none' })
  })
})
