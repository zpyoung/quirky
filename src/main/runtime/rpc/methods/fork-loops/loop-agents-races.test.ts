import { describe, expect, it, vi } from 'vitest'
import { QuirkyRuntimeService } from '../../../quirky-runtime'
import { eraseRpcMethods, type RpcContext } from '../../core'
import { LOOP_AGENT_METHODS } from './loop-agents'
import { LOOP_RACE_METHODS } from './loop-races'
import { bindAdaptiveLoopOperations } from './service-binding'

const methods = eraseRpcMethods([...LOOP_AGENT_METHODS, ...LOOP_RACE_METHODS])

function call(name: string, params: object, context: RpcContext): unknown {
  const method = methods.find((entry) => entry.name === name)
  return method?.handler(method.params?.parse({ loopId: 'loop-1', ...params }), context)
}
const accepts = (name: string, params: object): boolean | undefined =>
  methods.find((entry) => entry.name === name)?.params?.safeParse({ loopId: 'loop-1', ...params })
    .success

const start = { purpose: 'apply', expectedRevision: { action: 3, config: 1 } }
const answer = { raceId: 'race-1', revision: 4, answer: { kind: 'keep-current' } }
const requests: [string, object][] = [
  ['loops:agents', {}],
  ['loops:dismissFinding', { findingId: 'f1', reason: 'Not a defect' }],
  ['loops:races', {}],
  ['loops:startRace', start],
  ['loops:answerRace', answer]
]

it.each(requests)('says that a host without it does not support %s', (name, params) => {
  const runtime = new QuirkyRuntimeService()
  expect(() => call(name, params, { runtime })).toThrow(
    expect.objectContaining({
      code: 'loop_runtime_unavailable',
      message: `This host doesn't support ${name} yet`
    })
  )
})

it('tells the host who asks to dismiss a finding, start a race or answer one', () => {
  const runtime = new QuirkyRuntimeService()
  const operations = { dismissFinding: vi.fn(), startRace: vi.fn(), answerRace: vi.fn() }
  bindAdaptiveLoopOperations(runtime, operations)
  const context = { runtime, orchestrationCompatibilityEvidence: { paneKey: 'tab-1:leaf-1' } }
  call('loops:dismissFinding', { findingId: 'f1', reason: '  Not a defect ' }, context)
  call('loops:startRace', start, context)
  call('loops:answerRace', answer, context)

  const caller = expect.objectContaining({ paneKey: 'tab-1:leaf-1' })
  expect(operations.dismissFinding.mock.calls).toEqual([
    [{ loopId: 'loop-1', findingId: 'f1', reason: 'Not a defect' }, caller]
  ])
  expect(operations.startRace.mock.calls).toEqual([[{ loopId: 'loop-1', ...start }, caller]])
  expect(operations.answerRace.mock.calls).toEqual([[{ loopId: 'loop-1', ...answer }, caller]])
})

describe('what a request may ask', () => {
  it('starts a race with the settings of the loop, except the waves of a repeated one', () => {
    expect(accepts('loops:startRace', { ...start, waves: 2 })).toBe(false)
    expect(accepts('loops:startRace', { ...start, approaches: [] })).toBe(false)
    expect(accepts('loops:startRace', { purpose: 'apply' })).toBe(false)
    const repeated = { ...start, purpose: 'compare', compareWith: 'race-1', waves: 2 }
    expect(accepts('loops:startRace', repeated)).toBe(true)
  })

  it('applies a result only with the token of its preview and the files to write', () => {
    const apply = { kind: 'apply', checkpoint: 2, token: 'token-1', paths: ['app.ts'] }
    const accepted = (chosen: object) =>
      accepts('loops:answerRace', { raceId: 'race-1', revision: 4, answer: chosen })
    expect(accepted(apply)).toBe(true)
    expect(accepted({ ...apply, token: undefined })).toBe(false)
    expect(accepted({ ...apply, paths: [] })).toBe(false)
    expect(accepted({ ...apply, includeNotOwned: true })).toBe(false)
  })

  it('needs a reason to dismiss a finding', () => {
    expect(accepts('loops:dismissFinding', { findingId: 'f1', reason: '  ' })).toBe(false)
  })
})
