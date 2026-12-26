import { beforeEach, expect, it, vi } from 'vitest'
import { raceOf } from '../../../shared/fork-loops/adaptive-loop.test-fixture'
import {
  LOOPS_AGENTS_RUNTIME_CAPABILITY,
  LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY,
  LOOPS_RACES_RUNTIME_CAPABILITY
} from '../../../shared/fork-loops/capability'
import { loopHostApi } from './loop-host-api'
import { setPairedContact } from './paired-loop-host.test-fixture'

const sent = vi.hoisted((): [string, unknown][] => [])

vi.mock('@/runtime/runtime-rpc-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callRuntimeRpc: async (_target: unknown, method: string, params: unknown) => {
    sent.push([method, params])
    return []
  }
}))

const loopId = 'loop-1'
const start = { loopId, purpose: 'apply', expectedRevision: { action: 3, config: 1 } } as const
const answer = { loopId, raceId: 'race-1', revision: 4, answer: { kind: 'cancel' } } as const
const dismissal = { loopId, findingId: 'f1', reason: 'Not a defect' }
const paired = loopHostApi({ kind: 'environment', environmentId: 'env-a' })

beforeEach(() => {
  sent.length = 0
})

it('sends nothing about agents or races to a paired host that does not name them', async () => {
  setPairedContact('env-a', 'live', ['loops.v1', 'loops.adaptive.v1'])
  const asked = [
    paired.agents(loopId),
    paired.dismissFinding(dismissal),
    paired.races(loopId),
    paired.startRace(start),
    paired.answerRace(answer),
    paired.edit(loopId, { race: raceOf(2) })
  ]
  for (const outcome of await Promise.allSettled(asked)) {
    expect(outcome).toMatchObject({
      status: 'rejected',
      reason: { message: expect.stringContaining('Update Quirky on the host') }
    })
  }
  expect(sent.filter(([method]) => method !== 'loops:list')).toEqual([])
})

it('asks a paired host that names them', async () => {
  setPairedContact('env-a', 'live', [
    'loops.v1',
    LOOPS_AGENTS_RUNTIME_CAPABILITY,
    LOOPS_RACES_RUNTIME_CAPABILITY
  ])
  await paired.agents(loopId)
  await paired.dismissFinding(dismissal)
  await paired.races(loopId, { limit: 5 })
  await paired.startRace(start)
  await paired.answerRace(answer)
  expect(sent.filter(([method]) => method !== 'loops:list')).toEqual([
    ['loops:agents', { loopId }],
    ['loops:dismissFinding', dismissal],
    ['loops:races', { loopId, limit: 5 }],
    ['loops:startRace', start],
    ['loops:answerRace', answer]
  ])
})

it('exports a result only from a paired host that keeps results', async () => {
  setPairedContact('env-a', 'live', ['loops.v1'])
  await expect(paired.exportCheckpoint(loopId, 3)).rejects.toThrow('Update Quirky on the host')
  setPairedContact('env-a', 'live', ['loops.v1', LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY])
  await paired.exportCheckpoint(loopId, 3)
  expect(sent.filter(([method]) => method !== 'loops:list')).toEqual([
    ['loops:exportCheckpoint', { loopId, checkpoint: 3 }]
  ])
})
