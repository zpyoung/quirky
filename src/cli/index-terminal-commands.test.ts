import { describe, expect, it } from 'vitest'
import {
  callMock,
  expectUsageError,
  listing,
  loggedJson,
  reply,
  run,
  stdout,
  useCli,
  worktree
} from './cli-main-fixture'

const FEATURE = 'path:/tmp/repo/feature'
const REMOTE = 'id:repo-1::/srv/quirky/feature'
const CLIENT_SRC = '/tmp/client/repo/src'
const BACKGROUND_TAB = { focus: false, rendererBacked: true, activate: false }
const noTerminals = { terminals: [], totalCount: 0, truncated: false }
const featureList = () => listing(worktree('/tmp/repo/feature', 'feature/foo', 'repo'))
const createdTerminal = () => ({
  terminal: { handle: 'term_1', worktreeId: 'repo-1::/tmp/repo/feature', title: 'Codex' }
})

/** `terminal create` argv; `title` and `command` may contain spaces. */
function terminalCreate(title: string, command: string, ...extra: string[]): string[] {
  return [
    ...`terminal create --worktree ${FEATURE}`.split(' '),
    '--title',
    title,
    ...(command ? ['--command', command] : []),
    ...extra,
    '--json'
  ]
}

describe('quirky cli terminal commands', () => {
  useCli()

  it('passes explicit focus through terminal.create', async () => {
    reply(createdTerminal())

    await run(terminalCreate('RUNNER', '', '--focus'))

    expect(callMock).toHaveBeenCalledWith('terminal.create', {
      worktree: FEATURE,
      command: undefined,
      title: 'RUNNER',
      focus: true,
      presentation: 'focused'
    })
  })

  it.each([
    [
      'keeps interactive Codex startup commands backgrounded unless focus is explicit',
      'Codex',
      'codex',
      BACKGROUND_TAB
    ],
    [
      'keeps Codex prompts after global options backgrounded unless focus is explicit',
      'Codex prompt',
      'codex -m gpt-5 "fix the flaky test"',
      BACKGROUND_TAB
    ],
    [
      'keeps interactive Claude startup commands backgrounded unless focus is explicit',
      'Claude',
      'claude',
      BACKGROUND_TAB
    ],
    [
      'does not force the visible terminal path for explicit Codex exec commands',
      'Codex exec',
      'codex exec summarize',
      { focus: false }
    ],
    [
      'does not force the visible terminal path for Codex exec commands after global options',
      'Codex exec',
      'codex -m gpt-5 --sandbox workspace-write exec summarize',
      { focus: false }
    ],
    [
      'does not force the visible terminal path for Codex review commands after long options',
      'Codex review',
      'codex --model=gpt-5 --sandbox=workspace-write review',
      { focus: false }
    ],
    [
      'does not force the visible terminal path for Codex help commands',
      'Codex help',
      'codex --help',
      { focus: false }
    ],
    [
      'keeps Claude print commands on the background terminal path',
      'Claude print',
      'claude -p "summarize"',
      { focus: false }
    ]
  ])('%s', async (_name, title, command, placement) => {
    reply(createdTerminal())

    await run(terminalCreate(title, command))

    expect(callMock).toHaveBeenCalledWith('terminal.create', {
      worktree: FEATURE,
      command,
      title,
      ...placement
    })
  })

  it('keeps explicit focus semantics when forcing Codex through the renderer path', async () => {
    reply(createdTerminal())

    await run(terminalCreate('Codex', 'codex', '--focus'))

    expect(callMock).toHaveBeenCalledWith('terminal.create', {
      worktree: FEATURE,
      command: 'codex',
      title: 'Codex',
      focus: true,
      presentation: 'focused',
      rendererBacked: true,
      activate: true
    })
  })

  it('prints terminal.read fallback screen lines in json mode', async () => {
    const tail = ['Claude Code', 'Checking files', 'Waiting for input']
    reply({
      terminal: {
        handle: 'term_worker',
        status: 'running',
        tail,
        truncated: false,
        limited: true,
        oldestCursor: '0',
        nextCursor: '3000',
        latestCursor: '3000',
        returnedLineCount: 3
      }
    })

    await run('terminal read --terminal term_worker --limit 120 --json')

    expect(callMock).toHaveBeenCalledWith('terminal.read', { terminal: 'term_worker', limit: 120 })
    expect(loggedJson().result.terminal.tail).toEqual([
      'Claude Code',
      'Checking files',
      'Waiting for input'
    ])
  })

  it('uses the resolved enclosing worktree for terminal consumers', async () => {
    reply(featureList(), noTerminals)

    await run('terminal list --worktree active --json', '/tmp/repo/feature/src')

    expect(callMock).toHaveBeenNthCalledWith(2, 'terminal.list', {
      worktree: 'id:repo::/tmp/repo/feature',
      limit: undefined,
      includeVisualLayouts: false
    })
  })

  it('requests visual layouts only for the human-readable terminal list', async () => {
    reply(featureList(), noTerminals)

    await run('terminal list --worktree active', '/tmp/repo/feature/src')

    expect(callMock).toHaveBeenNthCalledWith(
      2,
      'terminal.list',
      expect.objectContaining({ includeVisualLayouts: true })
    )
  })

  it('allows agent JSON clients to request visual layouts explicitly', async () => {
    const visualLayouts = [
      {
        worktreeId: 'repo::/tmp/repo/feature',
        worktreePath: '/tmp/repo/feature',
        root: { type: 'group', groupId: null, activeTabId: null, tabs: [] }
      }
    ]
    reply(featureList(), { ...noTerminals, visualLayouts })

    await run(
      'terminal list --worktree active --include-visual-layouts --json',
      '/tmp/repo/feature/src'
    )

    expect(callMock).toHaveBeenNthCalledWith(
      2,
      'terminal.list',
      expect.objectContaining({ includeVisualLayouts: true })
    )
    expect(loggedJson()).toMatchObject({ result: { visualLayouts } })
  })

  it('rejects implicit remote terminal create instead of resolving from client cwd', async () => {
    await expectUsageError(
      'terminal create --pairing-code remote-runtime --json',
      'Remote terminal create requires --worktree',
      CLIENT_SRC
    )
  })

  it.each([
    [
      'sends explicit remote terminal create worktree selectors unchanged',
      '',
      { command: undefined, title: undefined }
    ],
    [
      'does not force remote Codex terminal creates through a local renderer path',
      ' --command codex --title Codex',
      { command: 'codex', title: 'Codex' }
    ]
  ])('%s', async (_name, flags, sent) => {
    reply(createdTerminal())

    await run(
      `terminal create --worktree ${REMOTE}${flags} --pairing-code remote-runtime --json`,
      CLIENT_SRC
    )

    expect(callMock).toHaveBeenCalledWith('terminal.create', {
      worktree: REMOTE,
      ...sent,
      focus: false
    })
  })

  it('exits nonzero when terminal wait returns an unsatisfied blocked result', async () => {
    process.env.QUIRKY_TERMINAL_HANDLE = 'term_worker'
    reply({
      wait: {
        handle: 'term_worker',
        condition: 'tui-idle',
        satisfied: false,
        status: 'running',
        exitCode: null,
        blockedReason: 'codex-cwd-prompt'
      }
    })

    await run('terminal wait --terminal term_worker --for tui-idle')

    expect(callMock).toHaveBeenCalledWith(
      'terminal.wait',
      { terminal: 'term_worker', for: 'tui-idle', timeoutMs: undefined },
      { timeoutMs: 300000 }
    )
    expect(stdout()).toContain('blockedReason: codex-cwd-prompt')
    expect(process.exitCode).toBe(1)
  })
})
