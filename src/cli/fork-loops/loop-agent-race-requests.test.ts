import { expect, it } from 'vitest'
import {
  LOOPS_AGENTS_RUNTIME_CAPABILITY,
  LOOPS_RACES_RUNTIME_CAPABILITY
} from '../../shared/fork-loops/capability'
import type { HandlerContext } from '../dispatch'
import { loopAgentRaceRequests } from './loop-agent-race-requests'

function requestsTo(capabilities: string[]) {
  const sent: unknown[][] = []
  const call = async (...request: unknown[]) => {
    if (request[0] === 'status.get') {
      return { id: 'rpc-1', ok: true, result: { capabilities } }
    }
    sent.push(request)
    return { id: 'rpc-2', ok: true, result: [] }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the requests call only client.call; RuntimeClient's other members are unused.
  const client = { call } as unknown as HandlerContext['client']
  return { requests: loopAgentRaceRequests({ client }), sent }
}

const dismissal = { loopId: 'loop-1', findingId: 'f1', reason: 'Not a defect' }
const start = {
  loopId: 'loop-1',
  purpose: 'apply',
  expectedRevision: { action: 3, config: 1 }
} as const
const answer = {
  loopId: 'loop-1',
  raceId: 'race-1',
  revision: 4,
  answer: { kind: 'keep-current' }
} as const

it('sends nothing about agents or races to a host that does not name them', async () => {
  const older = requestsTo(['loops.v1', LOOPS_RACES_RUNTIME_CAPABILITY])
  await expect(older.requests.agents('loop-1')).rejects.toMatchObject({
    code: 'incompatible_runtime'
  })
  await expect(older.requests.dismissFinding(dismissal)).rejects.toThrow(/Update Quirky/)
  const other = requestsTo(['loops.v1', LOOPS_AGENTS_RUNTIME_CAPABILITY])
  await expect(other.requests.races('loop-1')).rejects.toMatchObject({
    code: 'incompatible_runtime'
  })
  await expect(other.requests.startRace(start)).rejects.toThrow(/can't race approaches/)
  await expect(other.requests.answerRace(answer)).rejects.toThrow(/can't race approaches/)
  expect([...older.sent, ...other.sent]).toEqual([])
})

it('asks a host that names them', async () => {
  const { requests, sent } = requestsTo([
    LOOPS_AGENTS_RUNTIME_CAPABILITY,
    LOOPS_RACES_RUNTIME_CAPABILITY
  ])
  await requests.agents('loop-1')
  await requests.dismissFinding(dismissal)
  await requests.races('loop-1', { limit: 5 })
  await requests.startRace(start)
  await requests.answerRace(answer)
  expect(sent).toEqual([
    ['loops:agents', { loopId: 'loop-1' }],
    ['loops:dismissFinding', dismissal],
    ['loops:races', { loopId: 'loop-1', limit: 5 }],
    ['loops:startRace', start],
    ['loops:answerRace', answer]
  ])
})
