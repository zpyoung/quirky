/** What the `present` tool tells the model it takes. Quirky checks every report again. */

export const REPORT_BYTES = 48 * 1024

const text = (maxLength: number, description?: string) => ({
  type: 'string',
  maxLength,
  ...(description ? { description } : {})
})
const strings = (maxItems: number, description?: string) => ({
  type: 'array',
  items: { type: 'string' },
  maxItems,
  ...(description ? { description } : {})
})
const choice = (...values: string[]) => ({ type: 'string', enum: values })
const list = (maxItems: number, items: object, description?: string) => ({
  type: 'array',
  minItems: 1,
  maxItems,
  items,
  ...(description ? { description } : {})
})
const object = (properties: Record<string, object>, ...required: string[]) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false
})

const content = {
  metrics: list(
    12,
    object(
      {
        label: text(80),
        value: text(80),
        delta: text(80),
        tone: choice('neutral', 'good', 'warn', 'bad')
      },
      'label',
      'value'
    ),
    'Headline numbers.'
  ),
  table: object(
    {
      columns: strings(20),
      rows: { type: 'array', maxItems: 500, items: strings(20, 'One cell per column.') }
    },
    'columns',
    'rows'
  ),
  comparison: object(
    {
      columns: strings(12, 'The options compared.'),
      rows: list(
        50,
        object(
          {
            label: text(120, 'What is compared.'),
            cells: strings(12, 'One cell per column.'),
            highlight: strings(12, 'Columns whose cell stands out.')
          },
          'label',
          'cells'
        )
      )
    },
    'columns',
    'rows'
  ),
  code: object({ text: { type: 'string' }, language: text(40) }, 'text'),
  status: list(
    200,
    object(
      {
        label: { type: 'string' },
        state: choice('ok', 'warn', 'bad', 'pending'),
        detail: { type: 'string' }
      },
      'label',
      'state'
    )
  ),
  files: list(
    300,
    object(
      {
        path: text(400),
        status: choice('added', 'modified', 'deleted', 'renamed', 'touched'),
        note: text(200)
      },
      'path',
      'status'
    )
  )
}

/** The fields of each coding template: `[]` marks a list and words in brackets are what it takes. A
 *  schema for them all would double the tool, and Quirky names each field that is wrong. */
export const TEMPLATE_FIELDS = {
  'decision.v1': {
    items: 'id, label (short), gains[], costs[], unknown',
    data: 'question, recommended (an item id), reason'
  },
  'review.v1': {
    items: 'id, label, severity (critical|high|medium|low), file, line, evidence'
  },
  'behavior-review.v1': {
    items: 'id, severity, trigger, before, after, unknown, evidence, tests[]'
  },
  'plan.v1': { items: 'id, label, needs[] (ids of items it waits for)', data: 'excluded[]' },
  'benchmark.v1': {
    items:
      'id, label, value, baseline, unit, baselineUnit (if it differs), kind (observed|projected), samples'
  }
}
/** What `data` of any of them can hold beside its items. */
export const EVIDENCE_FIELDS =
  'revision, baseRevision, coverage (complete|partial|stale|unavailable), gaps[], risks[], omitted (count of items you left out), checks[] of id and claim (passed|failed|not-run)'

const data = {
  ...object({ items: { type: 'array', maxItems: 200, items: { type: 'object' } } }, 'items'),
  additionalProperties: true,
  description: [
    'For the other templates, in place of summary and sections. Texts are single plain lines. Keep ids the same between reports and leave out what you don’t know. Item fields:',
    ...Object.entries(TEMPLATE_FIELDS).map(
      ([template, { items, ...own }]) =>
        `${template}: ${items}${'data' in own ? `; beside items: ${own.data}` : ''}`
    ),
    `Beside items, any: ${EVIDENCE_FIELDS}. Quirky shows its own record of each check. progress.v1 takes only a title.`
  ].join('\n')
}

export const PRESENT_PARAMETERS = object(
  {
    template: choice('report.v1', ...Object.keys(TEMPLATE_FIELDS), 'progress.v1'),
    title: text(120),
    summary: text(
      1200,
      'Only report.v1: the answer in one to three plain sentences, with no links, tables or code. The user reads it as your reply, above the report.'
    ),
    sections: list(
      12,
      object({ title: text(120), ...content }),
      'Only report.v1: each has an optional title and exactly one other field.'
    ),
    data,
    ask: { type: 'boolean', description: 'Coding templates: let the user choose items.' }
  },
  'title'
)
