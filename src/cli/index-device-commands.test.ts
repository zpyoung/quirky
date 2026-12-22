import { describe, expect, it } from 'vitest'
import { callMock, loggedJson, reply, rpcFailure, run, stderr, useCli } from './cli-main-fixture'

const gesture = (points: unknown) => [
  'emulator',
  'gesture',
  JSON.stringify(points),
  '--worktree',
  'id:wt-1',
  '--json'
]

describe('quirky cli device commands', () => {
  useCli()

  it('does not resolve implicit remote browser targets from client cwd', async () => {
    reply({
      tab: {
        browserPageId: 'page-1',
        index: 0,
        url: 'https://example.com',
        title: 'Example',
        active: true,
        worktreeId: 'repo-1::/srv/quirky/feature'
      }
    })

    await run('tab current --pairing-code remote-runtime --json', '/tmp/client/src')

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith('browser.tabCurrent', { worktree: undefined })
  })

  it('passes emulator gesture points through to the runtime', async () => {
    const points = [
      { type: 'begin', x: 0.5, y: 0.98, edge: 3 },
      { type: 'move', x: 0.5, y: 0.4, edge: 3 },
      { type: 'end', x: 0.5, y: 0.2, edge: 3 }
    ]
    reply({ ok: true })

    await run(gesture(points))

    expect(callMock).toHaveBeenCalledWith('emulator.gesture', {
      points,
      device: undefined,
      emulator: undefined,
      worktree: 'id:wt-1'
    })
  })

  it.each([
    [
      'outside normalized coordinates',
      [
        { type: 'begin', x: 1.2, y: 0.8 },
        { type: 'end', x: 0.5, y: 0.2 }
      ],
      '--points[0].x must be between 0 and 1'
    ],
    [
      'with invalid edge markers',
      [
        { type: 'begin', x: 0.5, y: 0.98, edge: 8 },
        { type: 'end', x: 0.5, y: 0.2, edge: 8 }
      ],
      'gesture point 0 edge must be an integer between 0 and 4'
    ]
  ])('rejects emulator gesture points %s', async (_name, points, message) => {
    await run(gesture(points))

    expect(callMock).not.toHaveBeenCalled()
    expect(loggedJson()).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument', message }
    })
    expect(process.exitCode).toBe(2)
  })
})

describe('file commands on a server with no app window', () => {
  useCli()

  // What a headless server (`quirky serve`, quirkyd) answers today: the bare token, flattened (#29822).
  const headlessRefusal = () =>
    rpcFailure({ code: 'runtime_error', message: 'renderer_unavailable' })
  const OPEN = 'file open src/App.tsx --worktree id:wt-1'

  it('explains the refusal instead of printing the raw token', async () => {
    callMock.mockRejectedValueOnce(headlessRefusal())

    await run(OPEN)

    expect(stderr()).toContain('This Quirky server has no app window')
    expect(stderr()).toContain('Next step: Open the file from the file explorer')
    expect(stderr().split('\n')[0]).not.toBe('renderer_unavailable')
    expect(process.exitCode).toBe(6)
  })

  it('keeps a stable code and recovery in --json output', async () => {
    callMock.mockRejectedValueOnce(headlessRefusal())

    await run('file diff src/App.tsx --worktree id:wt-1 --focus --json')

    const output = loggedJson()
    expect(output.ok).toBe(false)
    expect(output.error.code).toBe('renderer_unavailable')
    expect(output.error.message).toContain('no app window')
    expect(output.error.data.nextSteps).toHaveLength(2)
  })

  it('stops open-changed at the first refusal with the same explanation', async () => {
    reply({ entries: [{ path: 'a.ts', status: 'modified', area: 'unstaged' }] })
    callMock.mockRejectedValueOnce(headlessRefusal())

    await run('file open-changed --worktree id:wt-1')

    expect(stderr()).toContain('This Quirky server has no app window')
  })

  it('leaves other runtime errors untouched', async () => {
    callMock.mockRejectedValueOnce(
      rpcFailure({ code: 'runtime_error', message: 'chat_scratch_not_openable' })
    )

    await run(OPEN)

    expect(stderr()).toBe('chat_scratch_not_openable')
  })
})
