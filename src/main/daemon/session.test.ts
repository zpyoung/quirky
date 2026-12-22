import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Session } from './session'
import type { SessionOptions } from './session-options'
import { TerminalSessionTeardown } from './terminal-session-teardown'
import {
  IMMEDIATE_KILL_PHYSICAL_EXIT_TIMEOUT_MS as EXIT_BUDGET_MS,
  SESSION_FORCE_KILL_RETRY_MS as RETRY_MS
} from './session-termination-controller'
import {
  _resetPtyOwnerHostColorsForTest,
  setPtyOwnerHostColors
} from '../../shared/pty-owner-color-query-colors'

vi.mock('../pty-descendant-termination', () => ({
  killWithDescendantSweep: (_pid: number, killRoot: () => void) => killRoot()
}))

const MARKER = '\x1b]777;quirky-shell-ready\x07'
const PARTIAL = '\x1b]777;quirky-shell-ready'
const PROMPT = '\r\nuser@host $ '
const TUI_EXIT = '\x1b[?1049hTUI\x1b]133;D;137\x07'
const FG_QUERY = '\x1b]10;?\x07'
const BG_QUERY = '\x1b]11;?\x07'
const COLORS = {
  colors: { foreground: '#2e3434', background: '#ffffff' },
  deadlineMs: 5_000
}
const READY = { shellReadySupported: true }
const QUICK = { shellReadySupported: true, shellReadyTimeoutMs: 100 }

let session: Session
let pty: ReturnType<typeof fakePty>
const sent = () => pty.write.mock.calls.flat()

function fakePty() {
  let data: (chunk: string) => void = () => {}
  let exit: (code: number) => void = () => {}
  return {
    pid: 12345,
    getForegroundProcess: () => null,
    confirmShellForeground: vi.fn(async () => true),
    write: vi.fn((_chunk: string) => {}),
    resize: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    clear: vi.fn(),
    kill: vi.fn(() => void setTimeout(() => exit(0), 5)),
    forceKill: vi.fn((): void | Promise<void> => {}),
    signal: vi.fn(),
    dispose: vi.fn(),
    onData: (cb: typeof data) => void (data = cb),
    onExit: (cb: typeof exit) => void (exit = cb),
    emit: (...chunks: string[]) => chunks.forEach((chunk) => data(chunk)),
    exit: (code: number) => exit(code)
  }
}

function start(opts: Partial<SessionOptions> = {}) {
  pty = fakePty()
  session = new Session({
    sessionId: 'test-session',
    cols: 80,
    rows: 24,
    shellReadySupported: false,
    subprocess: pty,
    ...opts
  })
  return session
}

function attach() {
  const client = { onData: vi.fn(), onExit: vi.fn() }
  const token = session.attachClient(client)
  return { ...client, token, received: () => client.onData.mock.calls.map(([data]) => data) }
}

function holdConfirmation() {
  const gate = Promise.withResolvers<boolean>()
  pty.confirmShellForeground.mockImplementation(() => gate.promise)
  return gate.resolve
}

/** Makes `method` throw on its first call only. */
function rejectOnce(method: 'kill' | 'forceKill') {
  pty[method].mockReset().mockImplementationOnce(() => {
    throw new Error(`${method} rejected`)
  })
}

const gracefulClose = () =>
  new TerminalSessionTeardown(new Map([['test-session', session]])).killSession(
    'test-session',
    session,
    false
  )

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  session.dispose()
  vi.useRealTimers()
})

describe('lifecycle', () => {
  it.each([
    [false, 'unsupported'],
    [true, 'pending']
  ])('starts running with shell readiness %s as %s', (shellReadySupported, shellState) => {
    start({ shellReadySupported })
    expect([session.state, session.shellState]).toEqual(['running', shellState])
  })

  it('records the exit code and becomes exited', () => {
    start()
    pty.exit(42)
    expect([session.state, session.isAlive, session.exitCode]).toEqual(['exited', false, 42])
  })

  it('dispose marks the session exited and drops its snapshot', () => {
    start()
    expect(() => session.dispose()).not.toThrow()
    expect(session.state).toBe('exited')
    expect(session.getSnapshot()).toBeNull()
  })
})

describe('I/O', () => {
  it('fans data out to every attached client and skips detached tokens', () => {
    start()
    const first = attach()
    const second = attach()
    pty.emit('both')
    session.detachClient(first.token)
    pty.emit('second only')
    expect(first.received()).toEqual(['both'])
    expect(second.received()).toEqual(['both', 'second only'])
  })

  it('forwards writes, signals and resizes, including same-size ones', () => {
    start()
    session.write('ls\n')
    session.signal('SIGINT')
    session.resize(80, 24)
    session.resize(120, 40)
    expect(sent()).toEqual(['ls\n'])
    expect(pty.signal.mock.calls).toEqual([['SIGINT']])
    expect(session.isTerminating).toBe(false)
    expect(pty.resize.mock.calls).toEqual([
      [80, 24],
      [120, 40]
    ])
  })

  it.each(['\x1b]12;?\x1b\\', '\x1b[c', '\x1b[>c', '\x1b[5n', '\x1b[6n', '\x1b[?2004$p'])(
    'never lets the emulator reply to %j',
    async (query) => {
      start()
      pty.emit(query)
      await vi.advanceTimersByTimeAsync(0)
      expect(sent()).toEqual([])
    }
  )

  it('takes a snapshot with geometry, sequence, cwd and drained records', async () => {
    start({ wslDistro: 'Ubuntu' })
    pty.emit('first', '🟢second\r\n', '\x1b]7;file://DESKTOP-QUIRKY/home/jin/repo\x07')
    await vi.advanceTimersByTimeAsync(10)
    const snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({ cols: 80, rows: 24 })
    expect(session.getCwd()).toBe('\\\\wsl.localhost\\Ubuntu\\home\\jin\\repo')
    const taken = session.takePendingOutput(true)
    expect(taken?.records).toEqual([])
    const raw = 'first🟢second\r\n\x1b]7;file://DESKTOP-QUIRKY/home/jin/repo\x07'
    expect(taken?.drainedRecords).toEqual([{ kind: 'output', data: raw }])
    expect(taken?.snapshot?.outputSequence).toBe(snapshot?.outputSequence)
    expect(snapshot?.outputSequence).toBe(raw.length)
  })
})

describe('shell ownership', () => {
  it('ignores ownership markers in replayed history', () => {
    start({ historySeedChunks: [`${TUI_EXIT.replace('TUI', 'OLD-TUI')}old-shell-marker`] })
    expect(pty.confirmShellForeground).not.toHaveBeenCalled()
    expect(session.getSnapshot()?.terminalOwner).toBeUndefined()
  })

  it('shares one inspection per episode between parser and runtime requests', async () => {
    start()
    const confirm = holdConfirmation()
    await expect(session.confirmShellForeground()).resolves.toBe(false)
    expect(pty.confirmShellForeground).not.toHaveBeenCalled()
    pty.emit(`${TUI_EXIT}shell-marker`)
    const requests = [session.confirmShellForeground(), session.confirmShellForeground()]
    expect(pty.confirmShellForeground).toHaveBeenCalledTimes(1)
    confirm(true)
    await expect(Promise.all(requests)).resolves.toEqual([true, true])
    expect(pty.confirmShellForeground).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(session.getSnapshot()?.terminalOwner).toBe('shell'))
  })
})

describe('startup color queries', () => {
  it('classifies queries and cooked echoes before model, persistence and fanout', () => {
    start({ ownerBackend: 'windows-conpty', startupIngress: COLORS })
    const client = attach()
    const echo = ']10;rgb:2e2e/3434/3434\\'
    pty.emit(FG_QUERY, echo, 'prompt')
    expect(sent()).toEqual(['\x1b]10;rgb:2e2e/3434/3434\x1b\\'])
    expect(client.onData.mock.calls).toEqual([
      ['', FG_QUERY.length, true, FG_QUERY.length],
      ['', echo.length, true, FG_QUERY.length + echo.length],
      ['prompt']
    ])
    expect(session.takePendingOutput(false)?.records).toEqual([{ kind: 'output', data: 'prompt' }])
    const snapshot = session.getSnapshot()
    expect(snapshot?.outputSequence).toBe(FG_QUERY.length + echo.length + 'prompt'.length)
    expect(snapshot?.snapshotAnsi).toContain('prompt')
    expect(snapshot?.snapshotAnsi).not.toContain(']10;rgb')
  })

  it('releases a held cooked-echo prefix before taking a snapshot', () => {
    start({ ownerBackend: 'windows-conpty', startupIngress: COLORS })
    pty.emit(FG_QUERY, ']10;rgb:2e2e/')
    const snapshot = session.getSnapshot()
    expect(snapshot?.snapshotAnsi).toContain(']10;rgb:2e2e/')
    expect(snapshot?.outputSequence).toBe(`${FG_QUERY}]10;rgb:2e2e/`.length)
  })

  it.each(['posix-pty', 'windows-conpty'] as const)(
    'answers a late query itself on %s, so no view is asked',
    (ownerBackend) => {
      // Quirky's default theme: nothing reported colours for this session.
      const reply = '\x1b]10;rgb:ecec/eeee/f2f2\x1b\\'
      start({ ownerBackend })
      session.closeStartupQueryAuthority()
      const client = attach()
      client.onData.mockImplementation((d: string) => d.includes(FG_QUERY) && session.write(reply))
      pty.emit(FG_QUERY, 'prompt')
      expect(sent()).toEqual([reply])
      expect(client.onData.mock.calls).toEqual([
        ['', FG_QUERY.length, true, FG_QUERY.length],
        ['prompt']
      ])
      expect(session.getSnapshot()?.snapshotAnsi).not.toContain(']10;rgb')
    }
  )

  it('answers from daemon-wide colours pushed after the session started', () => {
    start({ startupIngress: COLORS })
    pty.emit(BG_QUERY)
    try {
      setPtyOwnerHostColors({ foreground: '#000000', background: '#123456' })
      pty.emit(BG_QUERY)
    } finally {
      _resetPtyOwnerHostColorsForTest()
    }
    expect(sent()).toEqual(['\x1b]11;rgb:ffff/ffff/ffff\x1b\\', '\x1b]11;rgb:1212/3434/5656\x1b\\'])
  })
})

describe('shell readiness gate', () => {
  it('answers DA1 once without forwarding it to a renderer', () => {
    start(READY)
    const client = attach()
    const da1 = '\x1b[0c'
    client.onData.mockImplementation((d: string) => d === da1 && session.write('\x1b[?1;2c'))
    pty.emit(da1)
    expect(client.onData).toHaveBeenCalledWith('', da1.length, true, da1.length)
    expect(session.takePendingOutput(false)?.records).toEqual([])
    expect(session.getSnapshot()?.outputSequence).toBe(da1.length)
    pty.emit(`${MARKER}prompt`)
    vi.advanceTimersByTime(30)
    expect(sent()).toEqual(['\x1b[?1;2c'])
  })

  it('holds only the startup command; user input reaches the current reader', () => {
    start(READY)
    session.writeStartupCommand('first\n')
    pty.emit(MARKER)
    expect(session.shellState).toBe('ready')
    session.write('second\n')
    expect(sent()).toEqual(['second\n'])
    pty.emit(PROMPT)
    vi.advanceTimersByTime(30)
    expect(sent()).toEqual(['second\n', 'first\n'])
  })

  it('contains live color replies without releasing queued startup input', async () => {
    const reply = '\x1b[?997;1n'
    start(QUICK)
    session.writeStartupCommand('codex\n')
    session.write(reply)
    await vi.advanceTimersByTimeAsync(0)
    expect(sent()).toEqual([reply])
    await vi.advanceTimersByTimeAsync(100)
    expect(sent()).toEqual([reply, 'codex\n'])
  })

  it('uses the short settle path when marker and prompt arrive together', () => {
    start(READY)
    session.writeStartupCommand('codex\n')
    pty.emit(`${MARKER}${PROMPT}`)
    expect(session.shellState).toBe('ready')
    vi.advanceTimersByTime(29)
    expect(sent()).toEqual([])
    vi.advanceTimersByTime(1)
    expect(sent()).toEqual(['codex\n'])
  })

  it('does not count bytes before the marker as prompt output', () => {
    start(READY)
    session.writeStartupCommand('codex\n')
    pty.emit(`last login\r\n${MARKER}`)
    expect(session.shellState).toBe('ready')
    vi.advanceTimersByTime(30)
    expect(sent()).toEqual([])
    pty.emit(PROMPT)
    vi.advanceTimersByTime(30)
    expect(sent()).toEqual(['codex\n'])
  })

  it.each([
    [['hello \x1b]777;quirky-shell-ready\x07% ']],
    [['hello \x1b]777;quirky-sh', 'ell-ready\x07% ']]
  ])('strips the marker from fanout, records and snapshot: %j', (chunks) => {
    start(READY)
    const client = attach()
    for (const chunk of chunks) {
      expect(session.shellState).toBe('pending')
      pty.emit(chunk)
    }
    expect(session.shellState).toBe('ready')
    expect(client.received().join('')).toBe('hello % ')
    expect(session.takePendingOutput(false)?.records).toEqual([
      { kind: 'output', data: 'hello % ' }
    ])
    expect(session.getSnapshot()?.snapshotAnsi).toContain('hello % ')
    expect(session.getSnapshot()?.snapshotAnsi).not.toContain('quirky-shell-ready')
  })

  it.each([
    [undefined, 15_000],
    [300, 300]
  ])('times out with override %s after %i ms', (shellReadyTimeoutMs, after) => {
    const report = vi.fn()
    start({ ...READY, shellReadyTimeoutMs, reportReadinessEvent: report })
    session.writeStartupCommand('codex\n')
    vi.advanceTimersByTime(after - 1)
    expect(sent()).toEqual([])
    vi.advanceTimersByTime(1)
    expect(session.shellState).toBe('timed_out')
    expect(sent()).toEqual(['codex\n'])
    expect(report.mock.calls).toEqual([
      [
        'shell-ready-timeout',
        expect.objectContaining({ sessionId: 'test-session', timeoutMs: after })
      ]
    ])
    // A basename: the shell path can carry a home dir.
    expect(report.mock.calls[0]?.[1].shell).not.toContain('/')
  })

  it('releases the barrier even when the diagnostic sink throws', () => {
    start({
      ...QUICK,
      reportReadinessEvent: () => {
        throw new Error('log sink unavailable')
      }
    })
    session.writeStartupCommand('codex\n')
    vi.advanceTimersByTime(100)
    expect([session.shellState, sent()]).toEqual(['timed_out', ['codex\n']])
  })

  it.each([
    ['timeout', () => vi.advanceTimersByTime(100)],
    ['exit', () => pty.exit(0)]
  ])('releases held marker-prefix bytes on %s', (_name, trigger) => {
    start(QUICK)
    const client = attach()
    pty.emit(PARTIAL)
    trigger()
    expect(client.received()).toEqual([PARTIAL])
    expect(session.takePendingOutput(false)?.records).toEqual([{ kind: 'output', data: PARTIAL }])
  })

  it('releases held bytes only for a teardown snapshot, not a live one', () => {
    start(QUICK)
    session.writeStartupCommand('codex\n')
    pty.emit(PARTIAL)
    const live = session.takePendingOutput(true)
    expect([live?.records, live?.drainedRecords]).toEqual([[], []])
    expect(live?.snapshot).toBeTruthy()
    pty.emit(`\x07${PROMPT}`)
    vi.advanceTimersByTime(30)
    expect([session.shellState, sent()]).toEqual(['ready', ['codex\n']])

    start(QUICK)
    pty.emit(PARTIAL)
    const final = session.takePendingOutput(true, { teardownSnapshot: true })
    expect(final?.records).toEqual([{ kind: 'output', data: PARTIAL }])
    expect(final?.snapshot).toBeTruthy()
  })

  it('cancels the post-ready flush gate when force-disposing', async () => {
    start(READY)
    session.writeStartupCommand('codex\n')
    pty.emit(MARKER)
    const disposed = session.forceKillAndDisposeSubprocess()
    pty.exit(137)
    await disposed
    vi.advanceTimersByTime(500)
    expect(sent()).toEqual([])
  })
})

describe('termination', () => {
  it('signals the child and tells clients when it exits', () => {
    start()
    const client = attach()
    void gracefulClose()
    expect(pty.kill).toHaveBeenCalled()
    expect(session.isTerminating).toBe(true)
    vi.advanceTimersByTime(5)
    expect(client.onExit.mock.calls.map(([code]) => code)).toEqual([0])
  })

  it('allows a graceful retry when the first kill is rejected', () => {
    start()
    rejectOnce('kill')
    expect(() => gracefulClose()).toThrow('kill rejected')
    expect(session.isTerminating).toBe(false)
    expect(() => gracefulClose()).not.toThrow()
    expect(pty.kill).toHaveBeenCalledTimes(2)
    expect(session.isTerminating).toBe(true)
  })

  it('force-kills after 5s, keeps ownership, and keeps late data and the real exit code', () => {
    start()
    pty.kill.mockImplementation(() => {})
    const client = attach()
    void gracefulClose()
    vi.advanceTimersByTime(5_000)
    expect(pty.forceKill).toHaveBeenCalled()
    expect([session.state, session.isTerminating]).toEqual(['running', true])
    pty.emit('late output')
    pty.exit(23)
    expect(client.onData).toHaveBeenCalledWith('late output')
    expect(client.onExit.mock.calls).toEqual([
      [23, session.incarnationId, { kind: 'operator_close' }]
    ])
    expect([session.state, session.exitCode]).toEqual(['exited', 23])
  })

  it('retries a rejected destructive force kill', async () => {
    start()
    rejectOnce('forceKill')
    const shutdown = session.forceKillAndWaitForExit()
    expect(pty.forceKill).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(RETRY_MS)
    expect(pty.forceKill).toHaveBeenCalledTimes(2)
    pty.exit(137)
    await shutdown
    expect(session.state).toBe('exited')
  })

  it('retries a rejected graceful-deadline force kill', async () => {
    start()
    rejectOnce('forceKill')
    pty.kill.mockImplementation(() => {})
    void gracefulClose()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pty.forceKill).toHaveBeenCalledTimes(1)
    expect(session.isTerminating).toBe(true)
    await vi.advanceTimersByTimeAsync(RETRY_MS)
    expect(pty.forceKill).toHaveBeenCalledTimes(2)
    pty.exit(137)
    expect([session.state, vi.getTimerCount()]).toEqual(['exited', 0])
  })

  it('starts a joining caller exit budget only after the shared force kill is sent', async () => {
    start()
    const signalled = Promise.withResolvers<void>()
    pty.forceKill.mockImplementation(() => signalled.promise)
    const first = session.forceKillAndWaitForExit()
    const joined = session.forceKillAndWaitForExit()
    const settled = vi.fn()
    void joined.then(settled, settled)
    await vi.advanceTimersByTimeAsync(EXIT_BUDGET_MS)
    expect(settled).not.toHaveBeenCalled()
    signalled.resolve()
    pty.exit(137)
    await Promise.all([first, joined])
    expect(pty.forceKill).toHaveBeenCalledTimes(1)
  })

  it('lets dispose join an in-flight force kill', async () => {
    start()
    const signalled = Promise.withResolvers<void>()
    pty.forceKill.mockImplementation(() => signalled.promise)
    void session.forceKillAndWaitForExit().catch(() => {})
    session.dispose()
    signalled.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(pty.forceKill).toHaveBeenCalledTimes(1)
  })
})
