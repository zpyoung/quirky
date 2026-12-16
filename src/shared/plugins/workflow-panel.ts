import { z } from 'zod'
import { validateChatAction, type ChatValues, type ChatView } from './chat-workflow'
import { pluginCommandIdSchema } from './plugin-manifest-fields'
import {
  createPanelMessageBudget,
  structuredCloneMessageBytes
} from './plugin-panel-message-budget'
import {
  PANEL_OWN_PLUGIN_MESSAGE_MAX_BYTES,
  PANEL_OWN_PLUGIN_RATE_LIMIT,
  PANEL_PUSH_TYPE,
  panelRequestEnvelope
} from './plugin-panel-session-wire'

type Blocks = ChatView['blocks']
export type WorkflowPanelSurface = 'transcript' | 'sidePanel'

const requiresChatRenderer = (text?: string) =>
  !!text &&
  /```|~~~|https?:\/\/|\](?:\(|\[)|<[a-z/]|\$[^$\n]+\$|(?:^|\s)[\w./-]+\.\w+:\d+/i.test(text)

// Keep previews and the inputs to each confirmation together in trusted UI.
export function isPanelBlock(block: Blocks[number]): boolean {
  return (
    !block.artifact &&
    block.html === undefined &&
    !block.actions?.some((a) => a.confirm) &&
    !requiresChatRenderer(block.body) &&
    !block.messages?.some((m) => requiresChatRenderer(m.text)) &&
    !block.fields?.some((f) =>
      f.choices?.some((c) => c.preview !== undefined || requiresChatRenderer(c.detail))
    )
  )
}

export function panelGroups(blocks: Blocks) {
  const groups: { panel: boolean; blocks: Blocks }[] = []
  for (const block of blocks) {
    const panel = isPanelBlock(block)
    const previous = groups.at(-1)
    if (previous?.panel === panel) {
      previous.blocks.push(block)
    } else {
      groups.push({ panel, blocks: [block] })
    }
  }
  return groups
}

export function createWorkflowPanelBudget() {
  const budget = createPanelMessageBudget({
    maxBytes: PANEL_OWN_PLUGIN_MESSAGE_MAX_BYTES,
    ...PANEL_OWN_PLUGIN_RATE_LIMIT
  })
  return (data: unknown) =>
    !budget.admit(Date.now(), structuredCloneMessageBytes(data, budget.maxBytes))
}

const token = z.string().min(1).max(128)
const id = pluginCommandIdSchema
const request = z.discriminatedUnion('action', [
  panelRequestEnvelope
    .extend({ action: z.literal('workflow.ready'), params: z.strictObject({}) })
    .strict(),
  panelRequestEnvelope
    .extend({
      action: z.literal('workflow.resize'),
      params: z.strictObject({ token, height: z.number().positive() })
    })
    .strict(),
  panelRequestEnvelope
    .extend({
      action: z.literal('workflow.update'),
      params: z.strictObject({
        token,
        id,
        value: z.union([z.string().max(65536), z.array(id).max(32)])
      })
    })
    .strict(),
  panelRequestEnvelope
    .extend({ action: z.literal('workflow.act'), params: z.strictObject({ token, id }) })
    .strict()
])

export function parseWorkflowPanelRequest(data: unknown, currentToken: string, blocks: Blocks) {
  const result = request.safeParse(data)
  if (!result.success) {
    return null
  }
  const message = result.data
  if (message.action === 'workflow.ready') {
    return message
  }
  if (message.params.token !== currentToken) {
    return null
  }
  if (message.action === 'workflow.resize') {
    return message
  }
  if (message.action === 'workflow.act') {
    return blocks.some((b) => isPanelBlock(b) && b.actions?.some((a) => a.id === message.params.id))
      ? message
      : null
  }
  const { id: fieldId, value } = message.params
  const block = blocks.find((b) => b.fields?.some((f) => f.id === fieldId))
  if (!block || !isPanelBlock(block)) {
    return null
  }
  try {
    validateChatAction(
      { version: 1, title: '', stepId: null, blocks: [block] },
      { kind: 'draft', values: { [fieldId]: value } }
    )
    return message
  } catch {
    return null
  }
}

export function workflowPanelPush(
  token: string,
  surface: WorkflowPanelSurface,
  blocks: Blocks,
  progress: ChatView['progress'],
  values: ChatValues,
  busy: boolean
) {
  const scoped: ChatValues = {}
  for (const block of blocks) {
    if (!isPanelBlock(block)) {
      throw new Error('Invalid workflow panel block')
    }
    for (const field of block.fields ?? []) {
      if (Object.hasOwn(values, field.id)) {
        scoped[field.id] = values[field.id]!
      }
    }
  }
  return {
    type: PANEL_PUSH_TYPE,
    pushes: [
      { kind: 'panel-slot', value: { token, surface, blocks, progress, values: scoped, busy } }
    ]
  }
}
