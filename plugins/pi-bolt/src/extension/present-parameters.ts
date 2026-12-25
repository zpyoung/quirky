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

export const PRESENT_PARAMETERS = object(
  {
    template: choice('report.v1'),
    title: text(120),
    summary: text(
      1200,
      'The answer in one to three plain sentences, with no links, tables or code. The user reads it as your reply, above the report.'
    ),
    sections: list(
      12,
      object({ title: text(120), ...content }),
      'Each has an optional title and exactly one other field.'
    )
  },
  'title',
  'summary',
  'sections'
)
