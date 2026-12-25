const inputs = (properties, required) => ({
  type: 'object',
  properties,
  ...(required ? { required } : {}),
  additionalProperties: false
})

const TOOLS = {
  resource_view_preview: {
    operation: 'preview',
    description:
      'Compose a read-only view of live resources and show it to the owner for review. Only the owner can save it.',
    inputSchema: inputs(
      {
        definition: {
          type: 'object',
          description:
            '{version: 1, title, description, sources: [{id, provider, type, key, schema}], blocks}. A block is {template: "note", text}, {template: "metric", label, value, detail?}, {template: "progress", label, done, total}, {template: "facts", label, items: [{label, value}]}, {template: "table", label, source, records, columns: [{label, field, format?, currency?}]}, {template: "columns", blocks} or {template: "section", label, blocks}. A value is {source, record, field, format?, currency?}. format is text, number, money or time. money needs currency, the path of its currency field. records is the start of the record IDs that become rows.'
        },
        revises: {
          type: 'string',
          description: 'The viewId of a saved view, to propose its next revision'
        },
        sample: {
          type: 'boolean',
          description: 'Show marked placeholders instead of live data'
        }
      },
      ['definition']
    )
  },
  resource_views_list: {
    operation: 'list',
    description: 'List the views that the owner has saved in this project.',
    inputSchema: inputs({})
  }
}

export const RESOURCE_VIEW_TOOLS = Object.entries(TOOLS).map(
  ([name, { description, inputSchema }]) => ({ name, description, inputSchema })
)

export const RESOURCE_VIEW_TOOL_INSTRUCTIONS =
  'When the owner wants a dashboard to keep, compose one with resource_view_preview. Take provider, type, schema and fields from resources_describe, and record IDs from resources_read. Bind only fields that are listed there, and give every label a clear name. A view holds plain text and field bindings, never code, markup, links or copied values. After refused, fix the listed problems and call it again. A preview is not saved: tell the owner that it waits for their review, in this chat when inChat is true and otherwise under Saved views, and never say that it was saved. resource_views_list shows what was saved.'

const MESSAGES = {
  missing: 'There is no such saved view',
  storage_unavailable: 'Saved views can’t be read on this computer',
  rate_limited: 'Too many requests. Wait before the next one'
}

const refusal = (code, message, details) => ({
  ok: false,
  code,
  message,
  ...(details ? { details } : {})
})

function fieldsOf(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}
}

export async function runResourceViewTool(ctx, request, { projectKey }) {
  const { method, name, input } = fieldsOf(request)
  if (method !== 'call' || !Object.hasOwn(TOOLS, name)) {
    return null
  }
  const { operation, inputSchema } = TOOLS[name]
  const values = fieldsOf(input)
  // An agent must not choose its own project.
  if (!Object.keys(values).every((key) => Object.hasOwn(inputSchema.properties, key))) {
    return refusal('invalid_input', `Unknown input for ${name}`)
  }
  let answer
  try {
    answer = await ctx.resourceViews[operation]({ ...values, projectKey })
  } catch (error) {
    if (error?.code === 'invalid_params') {
      return refusal('invalid_input', `Check the input of ${name}`)
    }
    throw error
  }
  switch (answer.status) {
    case 'refused':
      return refusal('refused', 'This view can’t be shown. Fix the listed problems', {
        problems: answer.problems
      })
    case 'unavailable':
      return refusal(
        answer.reason,
        MESSAGES[answer.reason],
        answer.retryAfterMs ? { retryAfterMs: answer.retryAfterMs } : undefined
      )
    default:
      return { ok: true, value: answer }
  }
}
