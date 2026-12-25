import { afterEach, describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status-ipc-payload'
import type { AgentPaneChange } from '../../agent-hooks/agent-transition-detector'
import { setWorkspaceLabelReader } from './item-origin'
import { PermissionSource, type HooklessWaitAlert } from './permission'
import { sourceTestLedger } from './source-test-ledger.test-fixture'
import { deriveInteractivePrompt } from '../../../shared/agent-hook-listener/interactive-tool'
import { parseClaudeBashApproval } from '../../../shared/claude-terminal-permission'
import { CLAUDE_BASH_ROUND24_SCREENS } from '../../../shared/__fixtures__/claude-bash-round24-screens'
import { CLAUDE_BASH_ROUND29_SCREENS } from '../../../shared/__fixtures__/claude-bash-round29-screens'
import { CLAUDE_BASH_REMOVAL_WARNING_SCREEN } from '../../../shared/__fixtures__/claude-bash-permission-screens'

const WORKSPACE = { worktreeId: 'repo-1::/work/invoice-rounding', sshHostId: null }
const PANE = 'tab-1:11111111-1111-4111-8111-111111111111'

function row(overrides: Partial<AgentStatusIpcPayload> = {}): AgentStatusIpcPayload {
  return {
    state: 'blocked',
    prompt: 'fix the rounding',
    agentType: 'claude',
    paneKey: PANE,
    connectionId: null,
    receivedAt: 1,
    stateStartedAt: 5_000,
    toolName: 'Bash',
    toolInput: 'rm -rf dist && pnpm build',
    lastAssistantMessage: 'I need to rebuild before the tests.',
    ...overrides
  }
}

function moved(to: 'needs-you' | 'working' | 'done' | 'rest', at = 5_000): AgentPaneChange {
  return {
    kind: 'moved',
    paneKey: PANE,
    workspace: WORKSPACE,
    from: 'working',
    to,
    at,
    transition: null
  }
}

function setup(workspace = WORKSPACE, readTerminalName?: (paneKey: string) => string | null) {
  const { ledger, dispose } = sourceTestLedger(() => 9_000)
  const state: { row: AgentStatusIpcPayload | null; screen?: readonly string[] | null } = {
    row: row()
  }
  const alerts: HooklessWaitAlert[] = []
  const source = new PermissionSource({
    ledger: () => ledger,
    readHookRow: () => state.row,
    workspaceOfRow: () => workspace,
    readTerminalName,
    readApprovalScreen: () => {
      if (state.screen !== undefined) {
        return state.screen
      }
      const command = parseClaudeBashApproval(state.row?.interactivePrompt)
      return command
        ? [
            'Bash command',
            ...command.split('\n'),
            'Do you want to proceed?',
            '❯ 1. Yes',
            '  2. No',
            'tab to amend · esc to cancel'
          ]
        : null
    },
    alertHooklessWait: (alert) => alerts.push(alert),
    now: () => 9_000
  })
  const open = () => ledger.snapshot().filter((item) => item.kind === 'permission')
  const ended = () => ledger.recent(9_000).filter((item) => item.kind === 'permission')
  return { source, ledger, state, alerts, open, ended, dispose }
}

describe('PermissionSource', () => {
  afterEach(() => {
    setWorkspaceLabelReader(null)
  })

  it('starts an item with the command, the agent and where it runs when a tool waits on you', () => {
    setWorkspaceLabelReader(() => ({
      projectLabel: 'quirky',
      workspaceLabel: 'invoice-rounding',
      workspaceKind: 'git'
    }))
    const { source, open, dispose } = setup(WORKSPACE, () => 'Rebuild the app')

    source.observe(moved('needs-you'))

    expect(open()).toEqual([
      expect.objectContaining({
        kind: 'permission',
        holdKey: `perm:${PANE}:5000`,
        title: 'Run rm -rf dist && pnpm build',
        command: 'rm -rf dist && pnpm build',
        context: 'I need to rebuild before the tests.',
        answerShape: 'none',
        counted: true,
        origin: expect.objectContaining({
          projectLabel: 'quirky',
          workspaceLabel: 'invoice-rounding',
          agentLabel: 'Claude',
          paneKey: PANE
        })
      })
    ])
    dispose()
  })

  it('shows the approval command rather than calling a tool permission an unnamed question', () => {
    const { source, state, open, dispose } = setup()
    const command = 'rm "$S"/{day,week,narrow}.png'
    state.row = row({
      state: 'waiting',
      toolInput: command,
      interactivePrompt: deriveInteractivePrompt('Bash', { command }, 'PermissionRequest')
    })

    source.observe(moved('needs-you'))

    expect(open()[0]).toMatchObject({
      title: `Run ${command}`,
      command,
      answerShape: 'allow-deny',
      answerOptions: [
        { id: 'allow', label: 'Yes' },
        { id: 'deny', label: 'No' }
      ],
      context: 'I need to rebuild before the tests.'
    })
    dispose()
  })

  it.each([...CLAUDE_BASH_ROUND24_SCREENS, ...CLAUDE_BASH_ROUND29_SCREENS])(
    'keeps $name terminal-only before an answer and displays Claude’s own warning',
    ({ command, tail, warning, clipped }) => {
      const { source, state, open, dispose } = setup()
      state.row = row({
        state: 'waiting',
        interactivePrompt: deriveInteractivePrompt('Bash', { command }, 'PermissionRequest')
      })
      state.screen = null
      source.observe(moved('needs-you'))
      const id = open()[0]?.id
      expect(open()[0]).toMatchObject({ answerShape: 'none', answerOptions: [] })
      state.screen = tail
      source.itemFor(PANE)
      expect(open()[0]).toMatchObject({
        id,
        command,
        answerShape: 'none',
        answerOptions: [],
        permissionWarning: warning ?? '',
        commandClipped: clipped,
        context: warning ?? 'I need to rebuild before the tests.'
      })
      dispose()
    }
  )

  it('keeps a complete dialog terminal-only when Claude warns about the command', () => {
    const { source, state, open, dispose } = setup()
    const { command, tail } = CLAUDE_BASH_REMOVAL_WARNING_SCREEN
    state.row = row({
      state: 'waiting',
      interactivePrompt: deriveInteractivePrompt('Bash', { command }, 'PermissionRequest')
    })
    state.screen = tail
    source.observe(moved('needs-you'))
    expect(open()[0]).toMatchObject({
      answerShape: 'none',
      answerOptions: [],
      context:
        "Claude Code can't be sure it read this command the way the shell will, so it can't rule out a dangerous removal. Read the command, and don't go ahead if you can't tell what it does. ⚠ Claude Code will automatically block this request in 1:32, to avoid holding up an unattended session"
    })
    dispose()
  })

  const countdownCommand = 'rm $S/*.png; node $S/shot.mjs $S; echo $?; ls $S/*.png'
  const countdown =
    '⚠ Claude Code will automatically block this request in 1:32, to avoid holding up an unattended session'

  // neither round showed a countdown alone; this screen takes round 20's countdown without its removal warning
  it('keeps Yes, No and the agent’s words beside a countdown alone', () => {
    const { source, state, open, dispose } = setup()
    state.row = row({
      state: 'waiting',
      interactivePrompt: deriveInteractivePrompt(
        'Bash',
        { command: countdownCommand },
        'PermissionRequest'
      )
    })
    state.screen = [
      ' Bash command',
      ' Retake the week screenshots',
      ` ${'╌'.repeat(100)}`,
      ` │ ${countdownCommand}`,
      ` ${'╌'.repeat(100)}`,
      ' ⚠ Claude Code will automatically block this request in 1:32, to avoid holding up an unattended',
      ' session',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. No',
      ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
    ]
    source.observe(moved('needs-you'))
    expect(open()[0]).toMatchObject({
      answerShape: 'allow-deny',
      permissionWarning: countdown,
      context: `${countdown}\n\nI need to rebuild before the tests.`
    })
    dispose()
  })

  // round 22's clipped dialog (perm8-terminal.png): the heading has scrolled away and 12 lines are hidden
  it('shows the removal warning and its countdown on a clipped dialog, with no Yes or No', () => {
    const { source, state, open, dispose } = setup()
    const command = `node $S/shot.mjs <<'EOF'\nprocess.exit(0);\nEOF\n${countdownCommand}`
    state.row = row({
      state: 'waiting',
      interactivePrompt: deriveInteractivePrompt('Bash', { command }, 'PermissionRequest')
    })
    state.screen = [
      ' │ process.exit(0);',
      ' │ EOF',
      ` │ ${countdownCommand}`,
      ` ${'╌'.repeat(100)}`,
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
    source.observe(moved('needs-you'))
    const warning =
      'Dangerous rm operation on possibly-empty variable path: $S/*.png in `rm $S/*.png` (rewrite it as "${S:?}"/*.png or use a literal path) ⚠ Claude Code will automatically block this request in 1:10, to avoid holding up an unattended session'
    expect(open()[0]).toMatchObject({
      answerShape: 'none',
      answerOptions: [],
      permissionWarning: warning,
      context: warning
    })
    dispose()
  })

  it('removes inline answers when a verified dialog becomes unreadable, without replacing the item', () => {
    const { source, state, open, dispose } = setup()
    state.row = row({
      state: 'waiting',
      interactivePrompt: deriveInteractivePrompt('Bash', { command: 'pwd' }, 'PermissionRequest')
    })
    source.observe(moved('needs-you'))
    const id = open()[0]?.id
    expect(open()[0]?.answerShape).toBe('allow-deny')
    state.screen = null
    source.itemFor(PANE)
    expect(open()[0]).toMatchObject({ id, answerShape: 'none', answerOptions: [] })
    dispose()
  })

  it('keeps the whole approval command and ends the old item when its command changes', () => {
    const { source, state, open, ended, dispose } = setup()
    const command = `printf '%s' '${'a'.repeat(240)}'`
    state.row = row({
      state: 'waiting',
      interactivePrompt: deriveInteractivePrompt('Bash', { command }, 'PermissionRequest')
    })
    source.observe(moved('needs-you'))
    const first = open()[0]
    expect(first).toMatchObject({ command, answerShape: 'allow-deny' })
    state.row = row({
      state: 'waiting',
      interactivePrompt: deriveInteractivePrompt('Bash', { command: 'pwd' }, 'PermissionRequest')
    })
    source.observe(moved('needs-you'))
    expect(open()).toHaveLength(1)
    expect(open()[0]).toMatchObject({ command: 'pwd', answerShape: 'allow-deny' })
    expect(open()[0]?.id).not.toBe(first?.id)
    expect(ended()[0]?.id).toBe(first?.id)
    dispose()
  })

  it.each([
    JSON.stringify({ approval: { tool: 'Bash', summary: 'pwd' } }),
    deriveInteractivePrompt('Edit', { file_path: '/work/file' }, 'PermissionRequest'),
    deriveInteractivePrompt('Bash', { command: 'a'.repeat(4001) }, 'PermissionRequest')
  ])('keeps incomplete and unsupported approvals terminal-only', (interactivePrompt) => {
    const { source, state, open, dispose } = setup()
    state.row = row({ state: 'waiting', interactivePrompt })
    source.observe(moved('needs-you'))
    expect(open()[0]?.answerShape).toBe('none')
    dispose()
  })

  it('keeps the tool description when an older host sends an unrecognized prompt envelope', () => {
    const { source, state, open, dispose } = setup()
    state.row = row({ state: 'waiting', interactivePrompt: '{"approval":{}}' })

    source.observe(moved('needs-you'))

    expect(open()[0]).toMatchObject({
      title: 'Run rm -rf dist && pnpm build',
      command: 'rm -rf dist && pnpm build'
    })
    dispose()
  })

  it('makes no item for a waiting row that has neither a tool nor a question', () => {
    const { source, state, open, dispose } = setup()
    state.row = row({
      state: 'waiting',
      agentType: 'gemini',
      toolName: undefined,
      toolInput: undefined
    })

    source.observe(moved('needs-you'))

    expect(open()).toEqual([])
    dispose()
  })

  it('titles a question the agent asked in its terminal by the question', () => {
    const { source, state, open, dispose } = setup()
    state.row = row({
      state: 'waiting',
      toolName: 'AskUserQuestion',
      toolInput: undefined,
      interactivePrompt: JSON.stringify({ questions: [{ question: 'Which database?' }] })
    })

    source.observe(moved('needs-you'))

    expect(open()[0]).toMatchObject({ title: 'Which database?' })
    dispose()
  })

  it('titles a Codex async question by its title', () => {
    const { source, state, open, dispose } = setup()
    state.row = row({
      state: 'waiting',
      agentType: 'codex',
      toolName: 'request_user_input_async',
      toolInput: undefined,
      interactivePrompt: JSON.stringify({ questions: [{ title: 'Pick a region' }] })
    })

    source.observe(moved('needs-you'))

    expect(open()[0]).toMatchObject({ title: 'Pick a region' })
    dispose()
  })

  it('shows every question and its choices when Codex asks two at once', () => {
    const { source, state, open, dispose } = setup()
    // the Runewright WRK-34 card, as the avatar read it off the Codex screen
    state.row = row({
      state: 'waiting',
      agentType: 'codex',
      toolName: 'request_user_input_async',
      toolInput: undefined,
      lastAssistantMessage: undefined,
      interactivePrompt: JSON.stringify({
        questions: [
          {
            title: 'What would help you recognise enemies while they move?',
            options: [
              'Different shapes for each kind',
              'Letters inside the dots',
              'Patterns inside the dots'
            ]
          },
          {
            title: 'When should the new markings appear?',
            options: [
              'Always, keeping the current colours',
              'Only when I switch them on',
              'Always, in black and white'
            ]
          }
        ]
      })
    })

    source.observe(moved('needs-you'))

    expect(open()).toEqual([
      expect.objectContaining({
        title: '2 questions: What would help you recognise enemies while they move?',
        context: [
          '1. What would help you recognise enemies while they move?',
          '   • Different shapes for each kind',
          '   • Letters inside the dots',
          '   • Patterns inside the dots',
          '2. When should the new markings appear?',
          '   • Always, keeping the current colours',
          '   • Only when I switch them on',
          '   • Always, in black and white',
          '',
          'Answer them in its terminal (Shift+← opens them), or tell the avatar your choices.'
        ].join('\n'),
        answerShape: 'none'
      })
    ])
    dispose()
  })

  it.each(['claude', 'codex'] as const)(
    'shows %s terminal-only trust context without an answer control or an assistant message',
    (agentType) => {
      const { source, state, open, dispose } = setup()
      state.row = row({
        state: 'waiting',
        agentType,
        toolName: undefined,
        toolInput: undefined,
        lastAssistantMessage: undefined,
        interactivePrompt: JSON.stringify({
          questions: [{ title: 'Trust this folder?' }],
          context: 'Folder access\n/work/untrusted-folder\n1. Trust and continue\n2. Quit'
        })
      })

      source.observe(moved('needs-you'))

      expect(open()).toEqual([
        expect.objectContaining({
          title: 'Trust this folder?',
          context: 'Folder access\n/work/untrusted-folder\n1. Trust and continue\n2. Quit',
          answerShape: 'none',
          counted: true
        })
      ])
      expect(open()[0]?.command).toBeUndefined()
      dispose()
    }
  )

  it('names a floating coordinator and refreshes a late rename without starting another wait', () => {
    const workspace = { worktreeId: 'global-floating-terminal', sshHostId: null }
    let name = 'Claude'
    const { source, state, open, dispose } = setup(workspace, () => name)
    state.row = row({
      worktreeId: workspace.worktreeId,
      state: 'waiting',
      toolName: undefined,
      toolInput: undefined,
      lastAssistantMessage: undefined,
      interactivePrompt: JSON.stringify({
        questions: [{ title: 'Trust this folder?' }],
        context: '/profile/plugin-workspaces/quirky.workstreams/notes-on-changes'
      })
    })
    const item = source.itemFor(PANE)
    expect(item?.origin?.workspaceLabel).toBe('Claude')

    name = 'Notes on changes · Orchestrator'
    source.refreshNames()

    expect(open()).toEqual([
      expect.objectContaining({
        id: item?.id,
        holdKey: `perm:${PANE}:5000`,
        title: 'Trust this folder?',
        context: '/profile/plugin-workspaces/quirky.workstreams/notes-on-changes',
        counted: true,
        answerShape: 'none',
        source: expect.objectContaining({ id: PANE, worktreeId: workspace.worktreeId }),
        origin: expect.objectContaining({
          workspaceLabel: 'Notes on changes · Orchestrator',
          agentLabel: 'Claude',
          paneKey: PANE
        })
      })
    ])
    dispose()
  })

  it('surfaces a Claude wait that names no tool or question, such as an MCP elicitation', () => {
    const { source, state, open, dispose } = setup()
    state.row = row({
      state: 'waiting',
      agentType: 'claude',
      toolName: undefined,
      toolInput: undefined
    })

    source.observe(moved('needs-you'))

    expect(open()).toHaveLength(1)
    expect(open()[0]).toMatchObject({ title: 'Claude needs your input' })
    dispose()
  })

  it('updates the one item when the same wait changes its command', () => {
    const { source, state, open, dispose } = setup()
    source.observe(moved('needs-you'))
    state.row = row({ toolInput: 'pnpm test' })

    source.observe(moved('needs-you'))

    expect(open()).toHaveLength(1)
    expect(open()[0]).toMatchObject({ command: 'pnpm test' })
    dispose()
  })

  it('ends as answered in the terminal when the agent goes back to work', () => {
    const { source, state, open, ended, dispose } = setup()
    source.observe(moved('needs-you'))
    state.row = row({ state: 'working', toolName: undefined, toolInput: undefined })

    source.observe(moved('working', 6_000))

    expect(open()).toEqual([])
    expect(ended()[0]?.resolution).toEqual({
      by: 'you',
      surface: 'terminal',
      reason: 'answered',
      at: 9_000
    })
    dispose()
  })

  it('keeps a question you stopped ended until the agent asks in a new turn', () => {
    const { source, ledger, state, open, ended, dispose } = setup()
    const askedAt = (stateStartedAt: number) =>
      row({
        state: 'waiting',
        stateStartedAt,
        mainAgent: { state: 'done', stateStartedAt },
        toolName: undefined,
        toolInput: undefined,
        lastAssistantMessage: 'Should I also update the docs?'
      })
    state.row = askedAt(5_000)
    source.observe(moved('needs-you'))
    const stopped = open()[0]!
    ledger.resolve(stopped.holdKey, {
      by: 'you',
      surface: 'desktop',
      reason: 'withdrawn',
      at: 9_000
    })

    source.refreshNames()

    expect(open()).toEqual([])
    expect(ended().map((item) => item.id)).toEqual([stopped.id])

    state.row = askedAt(6_000)
    source.observe(moved('needs-you', 6_000))

    expect(open()).toEqual([expect.objectContaining({ title: 'Should I also update the docs?' })])
    dispose()
  })

  it('shows another command the same wait moves on to after you stopped the first', () => {
    const { source, ledger, state, open, dispose } = setup()
    source.observe(moved('needs-you'))
    ledger.resolve(open()[0]!.holdKey, {
      by: 'you',
      surface: 'phone',
      reason: 'withdrawn',
      at: 9_000
    })
    state.row = row({ toolInput: 'pnpm test' })

    source.observe(moved('needs-you'))

    expect(open()).toEqual([expect.objectContaining({ command: 'pnpm test' })])
    dispose()
  })

  it.each(['done', 'rest'] as const)('ends as withdrawn when the agent stops at %s', (phase) => {
    const { source, state, open, ended, dispose } = setup()
    source.observe(moved('needs-you'))
    state.row = phase === 'rest' ? null : row({ state: 'done' })

    source.observe(moved(phase, 6_000))

    expect(open()).toEqual([])
    expect(ended()[0]?.resolution).toEqual({ by: 'source', reason: 'withdrawn', at: 9_000 })
    dispose()
  })

  it('leaves a chat to the chat prompt source, and a restored row alone', () => {
    const { source, state, open, dispose } = setup()
    state.row = row({ structuredHost: 'owned' })
    source.observe(moved('needs-you'))
    state.row = row({ restoredUnconfirmed: true })
    source.observe(moved('needs-you'))
    expect(open()).toEqual([])
    dispose()
  })

  it('records a hookless agent from its title, with no command, and alerts you once', () => {
    const { source, state, alerts, open, dispose } = setup()
    state.row = null

    source.observe(moved('needs-you', 7_000))
    source.observe(moved('needs-you', 7_500))

    expect(open()).toEqual([
      expect.objectContaining({ holdKey: `perm:${PANE}:7000`, title: expect.any(String) })
    ])
    expect(open()[0]?.command).toBeUndefined()
    expect(alerts).toEqual([
      expect.objectContaining({ holdKey: `perm:${PANE}:7000`, paneKey: PANE })
    ])
    dispose()
  })

  it('does not alert for a hook row: its own path already does', () => {
    const { source, alerts, dispose } = setup()
    source.observe(moved('needs-you'))
    expect(alerts).toEqual([])
    dispose()
  })

  it('gives a push the item of a wait the detector has not reported yet', () => {
    const { source, open, dispose } = setup()

    const item = source.itemFor(PANE)

    expect(item?.holdKey).toBe(`perm:${PANE}:5000`)
    expect(open()).toHaveLength(1)
    dispose()
  })

  it('ends an item a previous run left open once the hook rows have settled', () => {
    const { source, ledger, open, ended, dispose } = setup()
    source.observe(moved('needs-you'))
    const restarted = new PermissionSource({
      ledger: () => ledger,
      readHookRow: () => null,
      workspaceOfRow: () => null,
      now: () => 9_000
    })

    restarted.sweepStale()

    expect(open()).toEqual([])
    expect(ended()[0]?.resolution).toEqual({ by: 'source', reason: 'source-gone', at: 9_000 })
    dispose()
  })
})
