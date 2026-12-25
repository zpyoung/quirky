import { expect, it } from 'vitest'
import { analyzedFailure, basisOf, outline, stepNamed } from '../fixtures/analyzed-failure'
import { CHECKOUT, PIPELINE_STAGE, RETRIED_LAUNCH } from '../fixtures/failing-flows'
import { PLUGIN_PANELS, pluginPanels } from '../fixtures/golden-edits'

const CHECKOUT_START = { path: 'src/checkout.ts', symbol: 'checkout' }
const STAGE_START = { path: 'src/engine.ts', symbol: 'advance' }

it('skips the charge after a cart failure and leaves telemetry alone', async () => {
  const { result } = await analyzedFailure(CHECKOUT, {
    start: CHECKOUT_START,
    target: { path: 'src/cart.ts', symbol: 'loadCart' },
    fault: 'rejection'
  })
  expect(result).toMatchObject({ status: 'ok', basis: 'static', replay: 'owner_decides' })
  expect(outline(result)).toEqual({
    checkout: ['independent track', 'stopped reserveStock', 'stopped charge', 'stopped sendReceipt']
  })
  expect(basisOf(CHECKOUT, stepNamed(result, 'charge'))).toEqual([['failure', 'loadCart(userId)']])
  expect(stepNamed(result, 'track')).toMatchObject({
    reason: 'not_waited_for',
    assumptions: ['not_cancelled_elsewhere']
  })
  expect(basisOf(CHECKOUT, stepNamed(result, 'track'))).toContainEqual([
    'step',
    "track('checkout')"
  ])
  // Stock is only released for a failed charge, which this failure never gets to.
  expect(result.omitted.otherBranches).toBe(1)
})

it('names what a failed charge leaves behind and what may undo it', async () => {
  const { result } = await analyzedFailure(CHECKOUT, {
    start: CHECKOUT_START,
    target: { path: 'src/payments.ts', symbol: 'charge' },
    fault: 'timeout'
  })
  expect(outline(result)).toEqual({
    checkout: [
      'independent track',
      'independent loadCart',
      'independent reserveStock',
      'recovered releaseStock',
      'unreachable sendReceipt'
    ]
  })
  expect(result.frames[0]?.recoveries).toMatchObject([{ kind: 'catch', ends: ['returns'] }])
  expect(basisOf(CHECKOUT, stepNamed(result, 'sendReceipt'))).toEqual([
    ['exit', 'return { paid: false }'],
    ['handler', expect.stringContaining('await releaseStock(cart.id)')]
  ])
  expect(stepNamed(result, 'releaseStock')).toMatchObject({
    notes: ['may_compensate'],
    compensates: { name: 'reserveStock' }
  })
  expect(stepNamed(result, 'payment-gateway.gateway.reserve')).toMatchObject({
    category: 'independent',
    through: ['reserveStock'],
    notes: ['effect_before_failure']
  })
  // The gateway may have charged before the wait for it ended.
  expect(result.flows).toMatchObject([{ remote: 'uncertain' }])
  expect(stepNamed(result, 'payment-gateway.gateway.charge')).toMatchObject({
    category: 'unknown',
    reason: 'dependency_outcome_unknown'
  })
})

it('follows a disconnected host out of a Pipeline stage without a verdict on the worker', async () => {
  const start = { start: STAGE_START, fault: 'unavailable' }
  const connecting = await analyzedFailure(PIPELINE_STAGE, {
    ...start,
    target: { path: 'src/worker-host.ts', symbol: 'workers.connect' }
  })
  expect(outline(connecting.result)).toEqual({
    launchStage: ['independent runs.markStarting', 'stopped workers.start', 'stopped runs.commit'],
    advance: ['recovered runs.markUnverifiable', 'unreachable workers.observe']
  })
  expect(connecting.result.frames.map(({ result }) => result)).toEqual(['leaves', 'recovered'])
  expect(basisOf(PIPELINE_STAGE, stepNamed(connecting.result, 'workers.start'))).toContainEqual([
    'exit',
    "throw new Error('scope_unreachable')"
  ])

  const starting = await connecting.ask({
    target: { path: 'src/worker-host.ts', symbol: 'workers.start' }
  })
  expect(outline(starting)).toMatchObject({
    launchStage: [
      'independent runs.markStarting',
      'independent workers.connect',
      'stopped runs.commit'
    ]
  })
  expect(starting.flows).toMatchObject([{ remote: 'uncertain' }])
  expect(starting.steps.filter(({ category }) => category === 'unknown')).toMatchObject([
    { name: 'ssh-relay.relay.request', through: ['workers.start'] }
  ])
})

it('warns of a second worker when the answer to a launch is lost', async () => {
  const { result, ask } = await analyzedFailure(RETRIED_LAUNCH, {
    start: { path: 'src/launch.ts', symbol: 'launch' },
    target: { path: 'src/worker-host.ts', symbol: 'workers.start' },
    fault: 'lost_acknowledgement'
  })
  expect(result.flows).toMatchObject([
    { failed: { name: 'workers.start', repeatKey: 'operationId' }, remote: 'uncertain' }
  ])
  expect(result.retries).toMatchObject([
    {
      form: 'loop',
      repeats: 'workers.start',
      attempts: { state: 'capped', value: 3, label: 'MAX_ATTEMPTS' },
      delay: { state: 'capped', ms: 5000 }
    }
  ])
  expect(result.risks).toMatchObject([
    { kind: 'duplicate_dispatch', evidence: 'key_passed', retry: result.retries[0]?.id }
  ])
  expect(stepNamed(result, 'runs.commit')).toMatchObject({
    category: 'stopped',
    notes: ['retry_can_reach_it']
  })
  expect(stepNamed(result, 'runs.markUnverifiable')).toMatchObject({
    category: 'affected',
    reason: 'after_retries'
  })

  // An answer that says no leaves nothing to dispatch twice.
  const rejected = await ask({ fault: 'rejection' })
  expect(rejected).toMatchObject({ flows: [{ remote: 'reported_failed' }], risks: [] })
})

it('keeps the cap on attempts of a catalog fetch apart from the cap on its delay', async () => {
  const analyzed = async (side: 'before' | 'after') => {
    const files = pluginPanels(side)
    const text = 'pluginsApi.list()'
    const before = files[PLUGIN_PANELS]!.split(text)[0]!.split('\n')
    const [line, column] = [before.length, before.at(-1)!.length]
    const { result } = await analyzedFailure(files, {
      start: { path: PLUGIN_PANELS, symbol: '@call>@fetchPlugins' },
      target: { path: PLUGIN_PANELS, range: [line, column, line, column + text.length] },
      fault: 'rejection'
    })
    return result
  }
  const before = await analyzed('before')
  expect(before.retries).toMatchObject([
    {
      form: 'timer',
      attempts: { state: 'capped', value: 2, label: 'PLUGIN_LIST_MAX_RETRIES' },
      delay: { state: 'computed' }
    }
  ])
  expect(before.risks).toEqual([])

  const after = await analyzed('after')
  expect(after.retries).toMatchObject([
    { form: 'timer', attempts: { state: 'no_cap_found' }, delay: { state: 'capped', ms: 5000 } }
  ])
  expect(after.risks).toMatchObject([{ kind: 'no_retry_cap_found' }])
  // The list only changes when the catch belongs to the latest fetch.
  expect(stepNamed(after, 'console.error')).toMatchObject({
    category: 'affected',
    reason: 'depends_on_branch'
  })
})
