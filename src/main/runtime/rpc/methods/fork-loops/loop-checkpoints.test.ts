import { afterEach, expect, it } from 'vitest'
import { LOOP_CHECKPOINT_CHANNELS } from '../../../../../shared/fork-loops/loop-checkpoint-api'
import {
  createTradeoffLoop,
  removeCheckpointDirectories
} from '../../../../fork-loops/loop-checkpoint.test-support'
import { closeHarnessDatabases } from '../../../../fork-loops/loop-driver.test-support'
import { QuirkyRuntimeService } from '../../../quirky-runtime'
import { eraseRpcMethods, type RpcContext } from '../../core'
import { LOOP_CHECKPOINT_METHODS } from './loop-checkpoints'
import { bindLoopService } from './service-binding'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

it('compares the results of a loop over RPC, and lets a person choose but not its agent', async () => {
  const h = createTradeoffLoop([
    [90, 30],
    [80, 15],
    [70, 5],
    [75, 40]
  ])
  await h.run()
  const runtime = new QuirkyRuntimeService()
  bindLoopService(runtime, h.service)
  const call = async (name: string, params: object, context: Partial<RpcContext> = {}) => {
    const method = eraseRpcMethods(LOOP_CHECKPOINT_METHODS).find((entry) => entry.name === name)
    const answer = await method?.handler(method.params?.parse({ loopId: 'loop-1', ...params }), {
      runtime,
      ...context
    })
    return JSON.parse(JSON.stringify(answer))
  }
  const measured = (value: number) => ({ value, low: value, high: value, readings: 2, needed: 2 })
  expect((await call(LOOP_CHECKPOINT_CHANNELS.list, {})).comparison).toMatchObject({
    metrics: [
      { id: 'metric', label: 'Quality', unit: '%', direction: 'increase', minimumChange: 1 },
      { id: 'time', label: 'Duration', unit: 's', direction: 'decrease', minimumChange: 2 }
    ],
    baseline: 1,
    current: 4,
    results: [
      { standing: 'frontier', measures: { metric: measured(90), time: measured(30) } },
      { standing: 'frontier', measures: { metric: measured(80), time: measured(15) } },
      { standing: 'frontier', measures: { metric: measured(70), time: measured(5) } },
      {
        standing: 'dominated',
        dominatedBy: [
          { checkpoint: 1, better: ['metric', 'time'] },
          { checkpoint: 2, better: ['metric', 'time'] }
        ]
      }
    ],
    selection: { kind: 'ask', reason: 'choice_not_authorized', options: [1, 2, 3] },
    choice: null
  })

  const choose = (checkpoint: number | null, context?: Partial<RpcContext>) =>
    call(LOOP_CHECKPOINT_CHANNELS.choose, { checkpoint }, context)
  const { paneKey } = h.row()
  await expect(
    choose(2, { orchestrationCompatibilityEvidence: { paneKey: paneKey ?? '' } })
  ).rejects.toMatchObject({ code: 'loop_limit_refused' })
  expect((await choose(2)).comparison.choice).toMatchObject({ checkpoint: 2 })
  expect((await choose(null)).comparison.choice).toBeNull()
})
