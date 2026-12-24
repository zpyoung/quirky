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
import {
  CLAUDE_BASH_PERMISSION_SCREENS,
  CLAUDE_BASH_REMOVAL_WARNING_SCREEN,
  CLAUDE_BASH_MULTILINE_PERMISSION_SCREENS,
  CLAUDE_BASH_TIMEOUT_PERMISSION_SCREENS
} from '../../shared/__fixtures__/claude-bash-permission-screens'

import { CLAUDE_BASH_ROUND22_SCREENS } from '../../shared/__fixtures__/claude-bash-round22-screens'
import { CLAUDE_ROUND25_LINT } from '../../shared/__fixtures__/claude-bash-round25-screens'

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
  settleWrites = true,
  connectionId = '',
  dialog = { command: COMMAND, tail: Array<string>() },
  afterAnswer = ['✻ Working… (1s)', 'esc to interrupt']
} = {}) {
  const command = dialog.command
  const editor = {
    selected,
    visited: [selected],
    wraps: true,
    failAfterMove: false,
    command,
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
      const denyRow = dialog.tail.find((line) => /^\s*\d+\. No$/.test(line))
      const last = denyRow
        ? Number(/^\s*(\d+)\./.exec(denyRow)?.[1]) - 1
        : editor.extraOptions
          ? 3
          : 1
      if (data === '\x1b[B' || data === '\x1b[A') {
        const next = editor.selected + (data === '\x1b[B' ? 1 : -1)
        editor.selected = editor.wraps
          ? (next + last + 1) % (last + 1)
          : Math.max(0, Math.min(last, next))
        editor.visited.push(editor.selected)
        if (editor.failAfterMove) {
          editor.unreadable = true
        }
      } else if (data === '\r') {
        editor.submitted = editor.selected
        if (editor.acknowledge) {
          editor.visible = false
          if (!editor.screenOnly) {
            post({
              hook_event_name: editor.selected === 0 ? 'PostToolUse' : 'PostToolUseFailure',
              tool_name: 'Bash',
              tool_input: { command },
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
    agentHookServer.ingestRemote(event, connectionId || null)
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
    readApprovalScreen: () => [
      'Bash command',
      ...command.split('\n'),
      'Do you want to proceed?',
      '❯ 1. Yes',
      '  2. No',
      'tab to amend · esc to cancel'
    ],
    now: Date.now
  })
  cleanups.push(
    dispose,
    detector.subscribe((change) => source.observe(change)),
    detector.attach(agentHookServer)
  )
  post({ hook_event_name: 'UserPromptSubmit', prompt: 'Inspect the repository.' })
  const ask = (requestedCommand = command) => {
    post({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: requestedCommand },
      tool_use_id: 'command-1'
    })
    post({
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash',
      tool_input: { command: requestedCommand }
    })
  }
  ask()
  const item = ledger.snapshot()[0]
  if (!item) {
    throw new Error('Expected a permission in Needs you')
  }
  const footer = () =>
    `${editor.extraOptions && editor.selected === 1 ? '' : 'tab to amend · '}ctrl+x r to report unwanted prompt · esc to cancel`
  const capturedScreen = () => [
    ...dialog.tail.slice(0, -1).map((line) => {
      const row = /^\s*(?:❯|›|>)?\s*(\d+)\.\s+/.exec(line)
      if (!row) {
        return line
      }
      const label = line.replace(/^\s*(?:❯|›|>)?\s*/, '')
      const displayed =
        editor.selected === 1
          ? label
          : label.replace(
              'Yes, and don’t ask again for: gh pr *',
              'Yes, and don’t ask again for gh pr * commands in /Users/zpyoung/.workday-copy/projects/workday-runewright'
            )
      return `${editor.selected === Number(row[1]) - 1 ? '❯' : ' '} ${displayed}`
    }),
    footer()
  ]
  const read = vi.spyOn(terminal.runtime, 'readTerminal').mockImplementation(async () => ({
    handle: terminal.handle,
    status: 'running',
    truncated: false,
    nextCursor: null,
    source: editor.unreadable ? 'screen-unavailable' : 'screen',
    draft: editor.draft,
    tail: editor.visible
      ? dialog.tail.length > 0
        ? capturedScreen()
        : [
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
            footer()
          ]
      : afterAnswer
  }))
  return { ...terminal, editor, item, ledger, post, ask, read }
}

describe('Claude Bash permissions in Needs you', () => {
  it.each(
    CLAUDE_BASH_ROUND22_SCREENS.flatMap((dialog) =>
      ['allow', 'deny'].map((optionId) => ({ name: dialog.name, dialog, optionId }))
    )
  )('answers $optionId safely on the recorded $name screen', async ({ dialog, optionId }) => {
    const rig = await setup({ dialog, extraOptions: true })
    if (dialog.warning && optionId === 'allow') {
      await expect(
        answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId })
      ).rejects.toThrow('Claude warns about this command')
      expect(rig.writes).toEqual([])
      expect(rig.editor.submitted).toBe(-1)
      expect(rig.ledger.snapshot()).toHaveLength(1)
      return
    }
    const answer = answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId })
    await vi.runAllTimersAsync()
    await answer
    expect(rig.editor.submitted).toBe(optionId === 'allow' ? 0 : dialog.deny)
    expect(rig.editor.visited).toEqual(optionId === 'allow' ? [0] : [0, dialog.deny])
    expect(rig.writes).toEqual(optionId === 'allow' ? ['\r'] : ['\x1b[A', '\r'])
    expect(rig.ledger.snapshot()).toEqual([])
  })

  it.each(['allow', 'deny'])(
    'explains the warning and countdown without sending %s when command lines are off screen',
    async (optionId) => {
      const rig = await setup({
        dialog: {
          command: 'rm $S/*.png; node $S/shot.mjs $S; echo $?; ls $S/*.png',
          tail: [
            ' │ rm $S/*.png; node $S/shot.mjs $S; echo $?; ls $S/*.png',
            ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
            ' │ Dangerous rm operation on possibly-empty variable path: $S/*.png in `rm $S/*.png` (rewrite it as',
            ' │ "${S:?}"/*.png or use a literal path)',
            ' ⚠ Claude Code will automatically block this request in 1:10, to avoid holding up an unattended',
            ' session',
            ' Do you want to proceed?',
            ' ❯ 1. Yes',
            '   2. No',
            ' ↑ 12 more lines',
            ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
          ]
        }
      })
      await expect(
        answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId })
      ).rejects.toThrow('dangerous removal; its screen says it will block this request in 1:10')
      expect(rig.writes).toEqual([])
      expect(rig.editor.submitted).toBe(-1)
      expect(rig.ledger.snapshot()).toHaveLength(1)
    }
  )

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
      expect(rig.writes).toEqual(['\x1b[B', '\x1b[B', '\r'])
      expect(rig.editor.visited).toEqual([2, 3, 0])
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
      expect(rig.writes).toEqual([extraOptions ? '\x1b[A' : '\x1b[B', '\r'])
      expect(rig.editor.visited).toEqual([0, extraOptions ? 3 : 1])
    }
  )

  it.each(
    CLAUDE_BASH_PERMISSION_SCREENS.flatMap((dialog) =>
      ['allow', 'deny'].map((optionId) => ({ name: dialog.name, dialog, optionId }))
    )
  )(
    'answers $optionId on the reported $name screen without selecting broader permissions',
    async ({ dialog, optionId }) => {
      const rig = await setup({ dialog, extraOptions: true })
      const answer = answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId })
      await vi.runAllTimersAsync()
      await answer
      expect(rig.editor.submitted).toBe(optionId === 'allow' ? 0 : 3)
      expect(rig.editor.visited).toEqual(optionId === 'allow' ? [0] : [0, 3])
      expect(rig.writes).toEqual(optionId === 'allow' ? ['\r'] : ['\x1b[A', '\r'])
      expect(rig.ledger.snapshot()).toEqual([])
    }
  )

  it.each([
    CLAUDE_BASH_REMOVAL_WARNING_SCREEN,
    ...CLAUDE_BASH_MULTILINE_PERMISSION_SCREENS.filter(
      (dialog) => dialog.name === 'reported screenshot-removal script'
    ),
    ...CLAUDE_BASH_TIMEOUT_PERMISSION_SCREENS
  ])('refuses Yes but preserves No when Claude warns: $command', async (dialog) => {
    const rig = await setup({ dialog })
    await expect(
      answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId: 'allow' })
    ).rejects.toThrow('Claude warns about this command. Open its terminal')
    expect(rig.writes).toEqual([])
    const answer = answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId: 'deny' })
    await vi.runAllTimersAsync()
    await answer
    expect(rig.editor.submitted).toBe(1)
    expect(rig.writes).toEqual(['\x1b[B', '\r'])
  })

  it.each(
    CLAUDE_BASH_MULTILINE_PERMISSION_SCREENS.filter(
      (dialog) => dialog.name !== 'reported screenshot-removal script'
    ).flatMap((dialog) =>
      ['allow', 'deny'].map((optionId) => ({ name: dialog.name, dialog, optionId }))
    )
  )('delivers $optionId for $name', async ({ dialog, optionId }) => {
    const rig = await setup({ dialog })
    const answer = answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId })
    await vi.runAllTimersAsync()
    await answer
    expect(rig.editor.submitted).toBe(optionId === 'allow' ? 0 : 1)
    expect(rig.writes).toEqual(optionId === 'allow' ? ['\r'] : ['\x1b[B', '\r'])
    expect(rig.ledger.snapshot()).toEqual([])
  })

  it.each(['allow', 'deny'])(
    'can deliver %s when the editable persistent-grant row was already selected',
    async (optionId) => {
      const dialog = CLAUDE_BASH_PERMISSION_SCREENS.find(
        (screen) => screen.name === 'editable persistent permission'
      )
      if (!dialog) {
        throw new Error('Expected the editable permission capture')
      }
      const rig = await setup({ dialog, selected: 1, extraOptions: true })
      const answer = answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId })
      await vi.runAllTimersAsync()
      await answer
      expect(rig.editor.submitted).toBe(optionId === 'allow' ? 0 : 3)
      expect(rig.editor.visited).toEqual(optionId === 'allow' ? [1, 0] : [1, 0, 3])
      expect(rig.writes).toEqual(
        optionId === 'allow' ? ['\x1b[A', '\r'] : ['\x1b[A', '\x1b[A', '\r']
      )
    }
  )

  it.each([
    { selected: 0, optionId: 'deny', landing: 3 },
    { selected: 1, optionId: 'deny', landing: 0 },
    { selected: 2, optionId: 'deny', landing: 3 },
    { selected: 1, optionId: 'allow', landing: 0 },
    { selected: 2, optionId: 'allow', landing: 3 },
    { selected: 3, optionId: 'allow', landing: 0 }
  ])(
    'never leaves a broader permission selected if a read fails after moving from $selected toward $optionId',
    async ({ selected, optionId, landing }) => {
      const rig = await setup({ selected, extraOptions: true })
      rig.editor.failAfterMove = true
      const answer = expect(
        answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId })
      ).rejects.toThrow('screen is unavailable')
      await vi.runAllTimersAsync()
      await answer
      expect(rig.editor.visited).toEqual([selected, landing])
      expect(rig.editor.selected).toBe(landing)
      expect(rig.editor.submitted).toBe(-1)
      expect(rig.writes).not.toContain('\r')
      expect(rig.ledger.snapshot()).toHaveLength(1)
    }
  )

  it.each([
    { selected: 0, optionId: 'deny' },
    { selected: 3, optionId: 'allow' }
  ])(
    'fails closed if endpoint wrapping is unavailable for $optionId',
    async ({ selected, optionId }) => {
      const rig = await setup({ selected, extraOptions: true })
      rig.editor.wraps = false
      const answer = expect(
        answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId })
      ).rejects.toThrow('editor is not ready')
      await vi.runAllTimersAsync()
      await answer
      expect(rig.editor.visited).toEqual([selected, selected])
      expect(rig.editor.submitted).toBe(-1)
      expect(rig.writes).not.toContain('\r')
    }
  )

  it('refuses Enter after another choice changes, leaving the highlight on No', async () => {
    const rig = await setup({ extraOptions: true })
    const read = rig.read.getMockImplementation()
    if (!read) {
      throw new Error('Expected the terminal screen reader')
    }
    rig.read.mockImplementation(async (...args) => {
      const screen = await read(...args)
      return {
        ...screen,
        tail: screen.tail.map((line) =>
          rig.editor.visited.length > 1
            ? line.replace('Yes, and don’t ask again', 'Yes, and allow all commands')
            : line
        )
      }
    })
    const answer = expect(
      answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId: 'deny' })
    ).rejects.toThrow('question changed')
    await vi.runAllTimersAsync()
    await answer
    expect(rig.editor.selected).toBe(3)
    expect(rig.writes).toEqual(['\x1b[A'])
    expect(rig.editor.submitted).toBe(-1)
  })

  it.each(['command', 'draft', 'selection', 'labels', 'episode', 'pty', 'human-input', 'overlap'])(
    'rechecks %s at the final Enter write boundary',
    async (change) => {
      const rig = await setup({ extraOptions: true })
      const send = rig.runtime.sendTerminal.bind(rig.runtime)
      vi.spyOn(rig.runtime, 'sendTerminal').mockImplementation((handle, input, options) => {
        if (input.text === '\r') {
          if (change === 'command') {
            rig.editor.command += '; rm -rf build'
          } else if (change === 'draft') {
            rig.editor.draft = 'do not send'
          } else if (change === 'selection') {
            rig.editor.selected = 1
          } else if (change === 'labels') {
            const read = rig.read.getMockImplementation()
            if (!read) {
              throw new Error('Expected the terminal screen reader')
            }
            rig.read.mockImplementation(async (...args) => {
              const screen = await read(...args)
              return {
                ...screen,
                tail: screen.tail.map((line) =>
                  line.replace('Yes, and don’t ask again', 'Yes, and allow all commands')
                )
              }
            })
          } else if (change === 'episode') {
            rig.ask('pwd')
          } else if (change === 'human-input') {
            rig.runtime.terminalRunFacts.recordInput('pty-prompt', 'driving', '\x1b[B')
          } else if (change === 'overlap') {
            rig.post({
              hook_event_name: 'PreToolUse',
              tool_name: 'Bash',
              tool_input: { command: COMMAND },
              tool_use_id: 'command-2'
            })
            rig.post({
              hook_event_name: 'PermissionRequest',
              tool_name: 'Bash',
              tool_input: { command: COMMAND }
            })
          } else {
            const leaf = rig.runtime.resolveLiveLeafForHandle(rig.handle)
            if (!leaf) {
              throw new Error('Expected the live terminal leaf')
            }
            vi.spyOn(rig.runtime, 'resolveLiveLeafForHandle').mockReturnValue({
              ...leaf,
              ptyId: 'replacement-pty'
            })
          }
        }
        return send(handle, input, options)
      })
      const answer = expect(
        answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId: 'deny' })
      ).rejects.toThrow()
      await vi.runAllTimersAsync()
      await answer
      expect(rig.writes).toEqual(['\x1b[A'])
      expect(rig.editor.submitted).toBe(-1)
    }
  )

  it.each(['allow', 'deny'])(
    'accepts screen evidence for %s when Claude has not emitted a final hook',
    async (optionId) => {
      const rig = await setup({ screenOnly: true })
      setNeedsYouLedger(rig.ledger)
      const dispatcher = new RpcDispatcher({ runtime: rig.runtime, methods: NEEDS_YOU_METHODS })
      const answer = dispatcher.dispatch(
        {
          id: 'answer',
          authToken: '',
          method: 'needsYou.answer',
          params: { itemId: rig.item.id, optionId, surface: 'desktop' }
        },
        { caller: DESKTOP_RPC_CALLER }
      )
      await vi.runAllTimersAsync()
      await expect(answer).resolves.toMatchObject({
        ok: true,
        result: { item: { state: 'resolved' } }
      })
      expect(rig.writes).toEqual(optionId === 'allow' ? ['\r'] : ['\x1b[B', '\r'])
      expect(rig.ledger.snapshot()).toEqual([])
    }
  )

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

  it.each(['allow', 'deny'])(
    'refuses %s on SSH without an authoritative request count',
    async (optionId) => {
      const rig = await setup({ connectionId: 'ssh-test' })
      await expect(
        answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId })
      ).rejects.toThrow('exactly one')
      expect(rig.writes).toEqual([])
    }
  )

  it.each(['allow', 'deny'])('refuses %s with overlapping identical requests', async (optionId) => {
    const rig = await setup()
    rig.post({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: COMMAND },
      tool_use_id: 'command-2'
    })
    rig.post({
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash',
      tool_input: { command: COMMAND }
    })
    const item = rig.ledger.snapshot()[0]
    if (!item) {
      throw new Error('Expected the newest request')
    }
    await expect(
      answerTerminalQuestion({ runtime: rig.runtime }, item, { optionId })
    ).rejects.toThrow('exactly one')
    expect(rig.writes).toEqual([])
  })

  it.each(['allow', 'deny'])(
    'refuses %s after human input until two seconds pass',
    async (optionId) => {
      const rig = await setup()
      rig.runtime.terminalRunFacts.recordInput('pty-prompt', 'driving', '\x1b[B')
      await expect(
        answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId })
      ).rejects.toThrow('just typed')
      expect(rig.writes).toEqual([])
      await vi.advanceTimersByTimeAsync(2000)
      const answer = answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId })
      await vi.runAllTimersAsync()
      await answer
      expect(rig.editor.submitted).toBe(optionId === 'allow' ? 0 : 1)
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

  it('clears the row when Claude stops after No, as on the round 25 screen', async () => {
    // claude sends no hook after a declined command; only its interrupted screen confirms it
    const rig = await setup({
      dialog: CLAUDE_ROUND25_LINT,
      screenOnly: true,
      afterAnswer: CLAUDE_ROUND25_LINT.afterNo
    })
    setNeedsYouLedger(rig.ledger)
    const dispatcher = new RpcDispatcher({ runtime: rig.runtime, methods: NEEDS_YOU_METHODS })
    const answer = dispatcher.dispatch(
      {
        id: 'answer',
        authToken: '',
        method: 'needsYou.answer',
        params: { itemId: rig.item.id, optionId: 'deny', surface: 'desktop' }
      },
      { caller: DESKTOP_RPC_CALLER }
    )
    await vi.runAllTimersAsync()
    await expect(answer).resolves.toMatchObject({
      ok: true,
      result: { item: { state: 'resolved', resolution: { by: 'you', answerLabel: 'No' } } }
    })
    expect(rig.writes).toEqual(['\x1b[A', '\r'])
    expect(rig.editor.submitted).toBe(3)
    expect(rig.ledger.snapshot()).toEqual([])
  })

  it.each([
    {
      name: 'a Yes on the interrupted screen',
      optionId: 'allow',
      after: CLAUDE_ROUND25_LINT.afterNo
    },
    {
      name: 'a No when only the older interrupt is on screen',
      optionId: 'deny',
      after: CLAUDE_ROUND25_LINT.closedWithoutAnswer
    }
  ])('does not count $name as confirmed', async ({ optionId, after }) => {
    const rig = await setup({ dialog: CLAUDE_ROUND25_LINT, screenOnly: true, afterAnswer: after })
    const answer = expect(
      answerTerminalQuestion({ runtime: rig.runtime }, rig.item, { optionId })
    ).rejects.toThrow('Claude has not confirmed the answer')
    await vi.runAllTimersAsync()
    await answer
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
