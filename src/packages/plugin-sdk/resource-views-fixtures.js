const RUN = 'run_7f3a'
const value = (field, format) => ({
  source: 'run',
  record: 'summary',
  field,
  ...(format ? { format } : {})
})

/** What a run cost and how far it got, from the one resource that has both. */
export const RUN_COST_VIEW = {
  version: 1,
  title: 'Run cost and progress',
  description: 'Shows how many stages of one pipeline run are done, what it cost and each stage.',
  sources: [{ id: 'run', provider: 'quirky.pipelines', type: 'run-delivery', key: RUN, schema: 1 }],
  blocks: [
    {
      template: 'columns',
      blocks: [
        {
          template: 'progress',
          label: 'Stages done',
          done: value('progress.done'),
          total: value('progress.total')
        },
        {
          template: 'metric',
          label: 'Cost so far',
          value: { ...value('cost.micros', 'money'), currency: 'cost.currency' },
          detail: value('cost.quality')
        }
      ]
    },
    {
      template: 'facts',
      label: 'Run',
      items: [
        { label: 'Delivery', value: value('delivery') },
        { label: 'Started', value: value('startedAt', 'time') }
      ]
    },
    {
      template: 'table',
      label: 'Stages',
      source: 'run',
      records: 'stage.',
      columns: [
        { label: 'Stage', field: 'name' },
        { label: 'Status', field: 'status' },
        { label: 'Attempt', field: 'attempt', format: 'number' }
      ]
    }
  ]
}

const COST_FIELDS = ['cost.micros', 'cost.currency', 'cost.quality']
const OTHER_FIELDS = [
  'progress.done',
  'progress.total',
  'delivery',
  'startedAt',
  'name',
  'status',
  'attempt'
]
const SUMMARY = {
  delivery: 'running',
  startedAt: '2026-01-15T09:30:00.000Z',
  progress: { done: 1, total: 2 }
}
const COST = { micros: '1200000', currency: 'USD', quality: 'reported' }

const reading = (revision, { fields, withheld, summary }) => ({
  status: 'open',
  viewId: 'view_1b9d6bcd',
  revision,
  definition: RUN_COST_VIEW,
  isSample: false,
  sources: [
    {
      ...RUN_COST_VIEW.sources[0],
      state: 'current',
      reason: null,
      observedAt: 1_768_469_400_000,
      fields,
      withheld,
      records: [
        { id: 'summary', value: summary },
        { id: 'stage.0', value: { name: 'Build', status: 'passed', attempt: 1 } },
        { id: 'stage.1', value: { name: 'Review', status: 'running', attempt: 1 } }
      ]
    }
  ]
})

/**
 * One saved view and what a consumer that pinned it gets from the host over time. The pin is all
 * that a consumer stores.
 */
export const PINNED_VIEW = {
  pin: {
    kind: 'record',
    pluginKey: 'lab.run-history',
    type: 'view',
    id: 'view_1b9d6bcd',
    revision: '1'
  },
  reference: { pluginKey: 'lab.run-history', viewId: 'view_1b9d6bcd' },
  granted: reading(1, {
    fields: [...OTHER_FIELDS, ...COST_FIELDS],
    withheld: [],
    summary: { ...SUMMARY, cost: COST }
  }),
  /** The same revision after the cost fields were withdrawn. */
  revoked: reading(1, { fields: OTHER_FIELDS, withheld: COST_FIELDS, summary: SUMMARY }),
  removed: { status: 'unavailable', reason: 'missing' }
}
