import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY } from '../../shared/fork-loops/capability'
import type { LoopRestorePreview, LoopRestoreRecord } from '../../shared/fork-loops/loop-checkpoint'
import type { HandlerContext } from '../dispatch'
import { HANDLER_GROUPS } from '../handler-group-manifest'
import { COMMAND_SPECS } from '../specs'
import { LOOP_CHECKPOINT_HANDLERS } from './checkpoint-handlers'
import { LOOP_CHECKPOINT_COMMAND_SPECS } from './checkpoint-specs'

const callMock = vi.fn()

const preview: LoopRestorePreview = {
  reference: {
    version: 1,
    loopId: 'loop-1',
    checkpoint: 3,
    objectiveRevision: 1,
    scope: 'loop',
    attempt: { n: 1, attempt: 0 },
    input: 'tree:abc',
    outputs: null,
    epoch: 0
  },
  token: 'token-1',
  files: [
    { path: 'app.ts', change: 'replace', owner: 'loop', state: 'ready', reason: null },
    {
      path: 'user.ts',
      change: 'replace',
      owner: 'mixed',
      state: 'needs-consent',
      reason: 'it was also changed outside the loop'
    }
  ],
  diff: '-worse\n+better\n',
  diffTruncated: false,
  effects: [
    { seq: 1, at: 0, iteration: null, kind: 'reported', description: 'deployed the preview' }
  ],
  recovery: { state: 'full', reasons: [] }
}

const restored: LoopRestoreRecord = {
  seq: 1,
  checkpoint: 3,
  trigger: 'user',
  state: 'applied',
  at: 0,
  files: ['app.ts'],
  reason: null,
  differs: [],
  diff: null
}

function answer(...results: unknown[]): void {
  for (const result of results) {
    callMock.mockResolvedValueOnce({ id: 'rpc-1', ok: true, result })
  }
}

function context(flags: [string, string | boolean][]): HandlerContext {
  return {
    flags: new Map(flags),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers under test call only client.call; RuntimeClient's other members are unused.
    client: { call: callMock } as unknown as HandlerContext['client'],
    cwd: '/repo',
    json: false
  }
}

const target: [string, string][] = [
  ['loop-id', 'loop-1'],
  ['checkpoint', '3']
]
const restore = LOOP_CHECKPOINT_HANDLERS['loop restore']
const capable = { capabilities: [LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY] }
let printed: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  callMock.mockReset()
  process.exitCode = undefined
  printed = vi.spyOn(console, 'log').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
  process.exitCode = undefined
})

describe('quirky loop restore', () => {
  it('is reachable, and refuses a host that keeps no checkpoints', async () => {
    const names = LOOP_CHECKPOINT_COMMAND_SPECS.map(({ path }) => path.join(' '))
    expect(Object.keys(LOOP_CHECKPOINT_HANDLERS)).toEqual(names)
    expect(HANDLER_GROUPS.find(({ keys }) => keys.includes('loop restore'))?.keys).toEqual(names)
    expect(COMMAND_SPECS).toEqual(expect.arrayContaining(LOOP_CHECKPOINT_COMMAND_SPECS))

    answer({ capabilities: ['loops.v1'] })
    await expect(restore?.(context(target))).rejects.toMatchObject({ code: 'incompatible_runtime' })
    expect(callMock).toHaveBeenCalledTimes(1)
  })

  it('only previews unless told to apply', async () => {
    answer(capable, preview)
    await restore?.(context(target))
    expect(callMock.mock.calls.slice(1)).toEqual([
      ['loops:previewRestore', { loopId: 'loop-1', checkpoint: 3 }]
    ])
    const output = String(printed.mock.calls[0]?.[0])
    expect(output).toContain('needs-consent  replace  user.ts  (mixed)')
    expect(output).toContain('reported: deployed the preview')
    expect(output).toContain('Token: token-1')
  })

  it('applies every file the loop owns, and none that it shares', async () => {
    answer(capable, preview, restored)
    await restore?.(context([...target, ['apply', 'token-1'], ['owned', true]]))
    expect(callMock.mock.lastCall).toEqual([
      'loops:applyRestore',
      { loopId: 'loop-1', checkpoint: 3, token: 'token-1', paths: ['app.ts'] }
    ])
    expect(process.exitCode).toBeUndefined()
  })

  it('fails the command when the host refused the restore', async () => {
    answer(capable, { ...restored, state: 'conflict', files: [], reason: 'app.ts: changed' })
    await restore?.(context([...target, ['apply', 'token-1'], ['path', 'app.ts']]))
    expect(printed).toHaveBeenCalledWith('Restored nothing: app.ts: changed.')
    expect(process.exitCode).toBe(1)
  })

  it.each<{ flags: [string, string | boolean][] }>([
    { flags: [['path', 'app.ts']] },
    { flags: [['apply', 'token-1']] },
    {
      flags: [
        ['apply', 'token-1'],
        ['export', true]
      ]
    }
  ])('rejects $flags before calling the host', async ({ flags }) => {
    await expect(restore?.(context([...target, ...flags]))).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    expect(callMock).not.toHaveBeenCalled()
  })
})
