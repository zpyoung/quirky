import '../runtime/rpc/unused-default-rpc-methods.test-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makePaneKey } from '../../shared/stable-pane-id'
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

const COMMAND = 'git status --short'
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
  selected = 0,
  extraOptions = false,
  acknowledge = true,
  screenOnly = false,
  settleWrites = true
} = {}) {
  const editor = {
    selected,
    command: COMMAND,
    draft: '',
    visible: true,
    unreadable: false,
    acknowledge,
    extraOptions,
    screenOnly,
    submitted: -1
  }
  let post: (payload: Record<string, unknown>) => void = () => {}
  const terminal = await createAgentPromptSubmissionRuntime(
    (_runtime, data) => {
      if (data === '\x1b[B') {
        editor.selected += 1
      } else if (data === '\x1b[A') {
        editor.selected -= 1
      } else if (data === '\r') {
        editor.submitted = editor.selected
        if (editor.acknowledge) {
          editor.visible = false
          if (!editor.screenOnly) {
            post({
              hook_event_name: editor.selected === 0 ? 'PostToolUse' : 'PostToolUseFailure',
              tool_name: 'Bash',
              tool_input: { command: COMMAND },
              tool_use_id: 'command-1'
            })
          }
        }
      }
    },
    'claude',
    undefined,
    undefined,
    { settleWrites }
  )
  const identity = await terminal.runtime.showTerminal(terminal.handle)
  const paneKey = makePaneKey(identity.tabId, identity.leafId)
  post = (payload) => {
    const event = _internals.normalizeHookPayload(
      'claude',
      buildBody(
        { session_id: 'session-permission', ...payload },
        { paneKey, tabId: identity.tabId, worktreeId: AGENT_PROMPT_TEST_WORKTREE_ID }
      ),
      'production'
    )
    if (!event) {
      throw new Error('Expected a Claude hook event')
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
  post({ hook_event_name: 'UserPromptSubmit', prompt: 'Inspect the repository.' })
  const ask = (command = COMMAND) => {
    post({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command },
      tool_use_id: 'command-1'
    })
    post({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command } })
  }
  ask()
  const item = ledger.snapshot()[0]
  if (!item) {
    throw new Error('Expected a permission in Needs you')
  }
  const read = vi.spyOn(terminal.runtime, 'readTerminal').mockImplementation(async () => ({
    handle: terminal.handle,
    status: 'running',
    truncated: false,
    nextCursor: null,
    source: editor.unreadable ? 'screen-unavailable' : 'screen',
    draft: editor.draft,
    tail: editor.visible
      ? [
          'Bash command',
          editor.command,
          'Do you want to proceed?',
          ...[
            'Yes',
            ...(editor.extraOptions
              ? ['Yes, and don’t ask again', 'Yes, and switch to auto mode']
              : []),
            'No'
          ].map(
            (label, index) => `${editor.selected === index ? '❯' : ' '} ${index + 1}. ${label}`
          ),
          'tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
        ]
      : ['✻ Working… (1s)', 'esc to interrupt']
  }))
  return { ...terminal, editor, item, ledger, post, ask, read }
}

describe('Claude Bash permissions in Needs you', () => {
  it.each(['desktop', 'phone'] as const)(
    'delivers a one-time Yes from %s and records the answer',
    async (surface) => {
      const rig = await setup({ selected: 2, extraOptions: true })
      setNeedsYouLedger(rig.ledger)
      const commit = vi.fn().mockResolvedValue(undefined)
      const reserve = vi
        .spyOn(rig.runtime, 'beginMobileInputFloor')
        .mockImplementation(() => ({ commit, rollback: () => {} }))
      const dispatcher = new RpcDispatcher({ runtime: rig.runtime, methods: NEEDS_YOU_METHODS })
      const answer = dispatcher.dispatch(
        {
          id: 'answer',
          authToken: '',
          method: 'needsYou.answer',
          params: { itemId: rig.item.id, optionId: 'allow', surface }
        },
        surface === 'phone'
          ? { pairedDeviceId: 'phone-1', clientKind: 'mobile', callerScope: { kind: 'mobile' } }
          : { caller: DESKTOP_RPC_CALLER }
      )
      await vi.runAllTimersAsync()
      await expect(answer).resolves.toMatchObject({
        ok: true,
        result: {
          item: { state: 'resolved', resolution: { by: 'you', surface, answerLabel: 'Yes' } }
        }
      })
      expect(rig.editor.submitted).toBe(0)
      expect(rig.writes).toEqual(['\x1b[A', '\x1b[A', '\r'])
      expect(rig.ledger.snapshot()).toEqual([])
      if (surface === 'phone') {
        expect(reserve).toHaveBeenCalledWith('pty-prompt', 'phone-1')
        expect(commit).toHaveBeenCalled()
      } else {
        expect(reserve).not.toHaveBeenCalled()
      }
    }
  )

  it.each([false, true])(
    'selects No without remembering permission or enabling auto mode, extra choices=%s',
    async (extraOptions) => {
      const rig = await setup({ extraOptions })
      const answer = answerTerminalQuestion({ runtime: rig.runtime }, rig.item, {
        optionId: 'deny'
      })
      await vi.runAllTimersAsync()
      await answer
      expect(rig.editor.submitted).toBe(extraOptions ? 3 : 1)
      expect(rig.writes).toEqual([
        ...Array.from({ length: extraOptions ? 3 : 1 }, () => '\x1b[B'),
        '\r'
      ])
    }
  )

  it('accepts screen evidence when a long-running command has not emitted its final hook', async () => {
    const rig = await setup({ screenOnly: true })
    setNeedsYouLedger(rig.ledger)
    const dispatcher = new RpcDispatcher({ runtime: rig.runtime, methods: NEEDS_YOU_METHODS })
    const answer = dispatcher.dispatch(
      {
        id: 'answer',
        authToken: '',
        method: 'needsYou.answer',
        params: { itemId: rig.item.id, optionId: 'allow', surface: 'desktop' }
      },
      { caller: DESKTOP_RPC_CALLER }
    )
    await vi.runAllTimersAsync()
    await expect(answer).resolves.toMatchObject({
      ok: true,
      result: { item: { state: 'resolved' } }
    })
    expect(rig.writes).toEqual(['\r'])
    expect(rig.ledger.snapshot()).toEqual([])
  })

  it.each(['command', 'draft', 'unreadable', 'dismissed'] as const)(
    'does not send input when the live screen is %s',
    async (change) => {
      const rig = await setup()
      if (change === 'command') {
        rig.editor.command = 'rm -rf /work/project'
      } else if (change === 'draft') {
        rig.editor.draft = 'My unsent note'
      } else if (change === 'unreadable') {
        rig.editor.unreadable = true
      } else {
        rig.editor.visible = false
      }
      await expect(
        answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId: 'allow' })
      ).rejects.toThrow()
      expect(rig.writes).toEqual([])
    }
  )

  it('refuses an old item after the command changes', async () => {
    const rig = await setup()
    rig.ask('pwd')
    await expect(
      answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId: 'allow' })
    ).rejects.toThrow('question changed')
    expect(rig.writes).toEqual([])
  })

  it('rechecks the screen at the write boundary', async () => {
    const rig = await setup()
    const dialog = await rig.read(rig.handle, { screen: true })
    rig.read.mockResolvedValueOnce(dialog).mockResolvedValueOnce(dialog)
    rig.editor.command = 'another command'
    const answer = expect(
      answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId: 'allow' })
    ).rejects.toThrow()
    await vi.runAllTimersAsync()
    await answer
    expect(rig.writes).toEqual([])
  })

  it('recognizes the complete command when Ink wraps it inside a gutter', async () => {
    const rig = await setup()
    rig.editor.command = '│ git stat\n│ us --short'
    const answer = answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId: 'allow' })
    await vi.runAllTimersAsync()
    await answer
    expect(rig.writes).toEqual(['\r'])
  })

  it('does not claim an unacknowledged answer succeeded', async () => {
    const rig = await setup({ acknowledge: false })
    const answer = expect(
      answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId: 'allow' })
    ).rejects.toThrow('has not confirmed')
    await vi.runAllTimersAsync()
    await answer
    expect(rig.writes).toEqual(['\r'])
    expect(rig.ledger.snapshot()).toHaveLength(1)
  })

  it('leaves older terminal transports and a phone-owned terminal untouched', async () => {
    const rig = await setup({ settleWrites: false })
    await expect(
      answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId: 'allow' })
    ).rejects.toThrow('could not be confirmed')
    expect(rig.writes).toEqual([])
    vi.spyOn(rig.runtime, 'getDriver').mockReturnValue({ kind: 'mobile', clientId: 'phone-1' })
    await expect(
      answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId: 'deny' })
    ).rejects.toThrow('question changed')
    expect(rig.writes).toEqual([])
  })
})
