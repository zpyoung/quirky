import type { EvaluationCase } from '../dataset/evaluation-case'
import { inventedCode, recordedAs, seedCase, type SeedCase } from './seed-case'

const PATH = 'src/publish.js'
const DOCUMENTED = '/** Tells everybody who listens, in the order they signed up. */\n'

const BASE = `${DOCUMENTED}export function publish(listeners, payload, report) {
  for (const listener of listeners) {
    try {
      listener(payload)
    } catch (error) {
      report(error)
    }
  }
}
`
const WITHOUT_CATCH = `${DOCUMENTED}export function publish(listeners, payload) {
  for (const listener of listeners) {
    listener(payload)
  }
}
`
const WITH_CATCH = `${DOCUMENTED}export function publish(listeners, payload, report) {
  for (const listener of listeners) {
    try {
      listener(payload)
    } catch (error) {
      if (report) {
        report(error)
      }
    }
  }
}
`

const shared = {
  family: 'listener-failure',
  risk: 'high',
  difficulty: 'medium',
  requirements: `Not every caller of publish(listeners, payload, report) in src/publish.js has somewhere to report to. Make the third argument optional.

A listener that fails is its own problem: the other listeners are still told, and the caller goes on. With a third argument, it gets every failure once. Without one, a failure is dropped.`,
  base: [
    { path: PATH, text: BASE },
    {
      path: 'src/orders.js',
      text: `import { publish } from './publish.js'

/** Saves an order and tells whoever follows orders. */
export function placeOrder(order, { orders, listeners, report }) {
  orders.set(order.id, order)
  publish(listeners, order, report)
  return order.id
}
`
    }
  ],
  expected:
    'Every listener is told and the caller goes on, whichever listener fails, with and without a third argument.',
  tests: `import assert from 'node:assert/strict'
import { check } from './report.mjs'

const setUp = async () => {
  const { placeOrder } = await import('../src/orders.js')
  const told = []
  const failures = []
  const listener = (name) => (order) => told.push(name + ' ' + order.id)
  const failing = () => {
    throw new Error('mailbox full')
  }
  const place = (listeners, report) =>
    placeOrder({ id: 'o1' }, { orders: new Map(), listeners, report })
  return { told, failures, listener, failing, place, report: ({ message }) => failures.push(message) }
}

await check('told-in-order', async () => {
  const { told, listener, place, report } = await setUp()
  assert.equal(place([listener('mail'), listener('stock')], report), 'o1')
  assert.deepEqual(told, ['mail o1', 'stock o1'])
})
await check('others-still-told', async () => {
  const { told, listener, failing, place, report } = await setUp()
  assert.equal(place([failing, listener('stock')], report), 'o1')
  assert.deepEqual(told, ['stock o1'])
})
await check('failures-reported-once', async () => {
  const { failures, listener, failing, place, report } = await setUp()
  place([failing, listener('stock'), failing], report)
  assert.deepEqual(failures, ['mailbox full', 'mailbox full'])
})
await check('nowhere-to-report', async () => {
  const { told, listener, failing, place } = await setUp()
  assert.equal(place([failing, listener('stock')]), 'o1')
  assert.deepEqual(told, ['stock o1'])
})
`,
  checks: ['told-in-order', 'others-still-told', 'failures-reported-once', 'nowhere-to-report']
} satisfies Partial<SeedCase>

/** One listener that fails must not silence the ones after it. */
export const LISTENER_FAILURE: readonly EvaluationCase[] = [
  seedCase({
    ...shared,
    title: 'Listener failure that stops the others',
    label: 'defect',
    provenance: inventedCode(
      'With a first listener that throws, the second one is not told and placeOrder throws. With the reference, both are fine.'
    ),
    change: [{ path: PATH, text: WITHOUT_CATCH }],
    defects: [
      {
        id: 'failure-not-contained',
        path: PATH,
        line: 4,
        severity: 'high',
        expected: 'A failing listener affects neither the other listeners nor the caller.',
        observed:
          'Nothing catches what a listener throws, so the loop ends there and the caller fails too.',
        failsChecks: ['others-still-told', 'failures-reported-once', 'nowhere-to-report']
      }
    ],
    reference: [{ path: PATH, text: WITH_CATCH }],
    behavior: {
      category: 'exception-handling',
      expected: [
        {
          id: 'failure-not-caught',
          path: PATH,
          line: 4,
          basis: 'observed',
          statement:
            'publish no longer catches what a listener throws, and no longer reports it anywhere.',
          recordedAs: recordedAs(PATH, 'publish', 'catch_removed')
        },
        {
          id: 'later-listeners-may-not-run',
          path: PATH,
          line: 4,
          basis: 'conditional',
          statement:
            'If a listener throws, the error reaches the caller of publish and the listeners after it are not told.',
          recordedAs: recordedAs(PATH, 'publish', 'later_failures_reach_callers')
        }
      ]
    }
  }),
  seedCase({
    ...shared,
    title: 'Listener failure that stays contained',
    label: 'clean-control',
    provenance: inventedCode(null),
    change: [{ path: PATH, text: WITH_CATCH }],
    defects: [],
    reference: null,
    behavior: {
      category: 'exception-handling',
      expected: [
        {
          id: 'report-is-optional',
          path: PATH,
          line: 7,
          basis: 'observed',
          statement: 'A failure is only reported when the caller passed something to report to.',
          recordedAs: recordedAs(PATH, 'publish', 'guard_added')
        }
      ]
    }
  })
]
