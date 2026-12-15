import { z } from 'zod'
import { pluginCommandIdSchema, pluginIdSchema } from './plugin-manifest-fields'

export const CHAT_WORKFLOW_CAPABILITY = 'plugins.chat.workflows.v1'
export const chatScopes = {
  'chat:context': 'Read workflow events and state only for chats where you start this workflow',
  'chat:render': 'Display interactive controls in those chats and their side panels',
  'chat:effects':
    'Request agent turns, restricted execution and owner-confirmed work in those chats'
} as const

const label = z.string().trim().min(1).max(256)
const text = z.string().max(65536)
const id = pluginCommandIdSchema
const locales = z.enum(['en', 'es', 'fr', 'ja', 'ko', 'zh'])
const translations = z.partialRecord(locales, label).optional()
const surface = z.enum(['composer', 'transcript', 'sidePanel'])
const tool = z.strictObject({
  id: pluginIdSchema,
  description: label,
  input: z.enum(['json', 'text', 'html', 'markdown', 'none'])
})
const unique = <T extends { id: string }>(items: T[]) =>
  new Set(items.map((item) => item.id)).size === items.length
export const chatContribution = z.strictObject({
  id: pluginIdSchema,
  slashCommand: pluginIdSchema.refine(
    (name) =>
      ![
        'clear',
        'compact',
        'debate',
        'model',
        'effort',
        'mode',
        'switch',
        'stop',
        'plan',
        'default'
      ].includes(name)
  ),
  title: label,
  translations,
  handler: id,
  schemaVersion: z.number().int().positive(),
  surfaces: z
    .array(surface)
    .min(2)
    .max(3)
    .refine(
      (items) =>
        items.includes('composer') &&
        items.includes('transcript') &&
        new Set(items).size === items.length
    ),
  skills: z.array(label).max(8).optional(),
  tools: z.array(tool).min(1).max(24).refine(unique),
  preferences: z
    .array(
      z.strictObject({
        id: pluginIdSchema,
        label,
        translations,
        maxLength: z.number().int().min(1).max(8192)
      })
    )
    .max(8)
    .refine(unique)
    .optional()
})
export type ChatContribution = z.infer<typeof chatContribution>

const option = z.strictObject({
  id,
  label,
  detail: text.optional(),
  recommended: z.boolean().optional(),
  preview: text.optional()
})
export const chatField = z
  .strictObject({
    id,
    label,
    hint: text.optional(),
    kind: z.enum(['text', 'single', 'multi']),
    choices: z.array(option).min(1).max(32).refine(unique).optional(),
    initial: z.union([text, z.array(id).max(32)]).optional(),
    required: z.boolean().optional()
  })
  .refine((f) => (f.kind === 'text') === !f.choices)
export const chatActionStyle = z.enum(['primary', 'secondary', 'danger', 'warning'])
export type ChatActionStyle = z.infer<typeof chatActionStyle>
const action = z.strictObject({
  id,
  label,
  style: chatActionStyle.optional(),
  submit: z.boolean().optional(),
  confirm: z.enum(['authorize', 'launch']).optional()
})
const block = z.strictObject({
  id,
  title: label.optional(),
  body: text.optional(),
  html: text.optional(),
  artifact: z
    .strictObject({
      id: pluginIdSchema,
      format: z.enum(['html', 'markdown']),
      pointField: id.optional()
    })
    .optional(),
  fields: z.array(chatField).max(16).refine(unique).optional(),
  actions: z.array(action).max(16).refine(unique).optional(),
  messages: z
    .array(z.strictObject({ id, author: label, text }))
    .max(100)
    .refine(unique)
    .optional(),
  layout: z.enum(['stack', 'columns', 'compact']).optional(),
  collapsed: z.boolean().optional()
})
export const chatView = z
  .strictObject({
    version: z.literal(1),
    title: label,
    stepId: id.nullable(),
    attention: label.optional(),
    blocks: z.array(block).max(128).refine(unique),
    rail: z.array(block).max(128).refine(unique).optional(),
    progress: z
      .array(z.strictObject({ id, label, state: z.enum(['past', 'current', 'future']) }))
      .max(32)
      .refine(unique)
      .optional()
  })
  .refine((view) => {
    const blocks = [...view.blocks, ...(view.rail ?? [])]
    return (
      unique(blocks) &&
      blocks.every(
        (b) =>
          !b.artifact?.pointField ||
          (b.artifact.format === 'html' &&
            b.fields?.some((f) => f.kind === 'text' && f.id === b.artifact?.pointField))
      ) &&
      unique(blocks.flatMap((b) => b.fields ?? [])) &&
      unique(blocks.flatMap((b) => b.actions ?? []))
    )
  }, 'Workflow control IDs must be unique')
export const chatValues = z
  .record(id, z.union([text, z.array(id).max(32)]))
  .refine((v) => Object.keys(v).length <= 128)
export type ChatValues = z.infer<typeof chatValues>
export type ChatView = z.infer<typeof chatView>

export const chatEvent = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('start'), text }),
  z.strictObject({ kind: z.literal('tool'), id: pluginIdSchema, input: z.json() }),
  z.strictObject({ kind: z.literal('action'), id, values: chatValues }),
  z.strictObject({ kind: z.literal('settled'), outcome: label, changed: z.boolean() }),
  z.strictObject({ kind: z.literal('resume') }),
  z.strictObject({ kind: z.literal('draft'), values: chatValues })
])
export type ChatEvent = z.infer<typeof chatEvent>
export const chatEffect = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('turn'), text: text.min(1) }),
  z.strictObject({
    kind: z.literal('store'),
    id: pluginIdSchema,
    format: z.enum(['html', 'markdown']),
    content: z.string().min(1).max(524288)
  }),
  z.strictObject({
    kind: z.literal('launch'),
    target: z.enum(['current', 'worktree']),
    artifact: pluginIdSchema,
    prompt: text.min(1)
  }),
  z.strictObject({ kind: z.literal('restart') })
])
export const chatTransition = z.strictObject({
  version: z.literal(1),
  state: z.json(),
  view: chatView,
  policy: z.enum(['restricted', 'paused', 'finished']),
  instructions: z.strictObject({ version: id, text: text.min(1) }),
  effects: z.array(chatEffect).max(6),
  result: z.json().optional()
})
export type ChatTransition = z.infer<typeof chatTransition>
export type ChatEffect = z.infer<typeof chatEffect>

export function validateChatAction(
  view: ChatView,
  event: Extract<ChatEvent, { kind: 'action' | 'draft' }>
) {
  const blocks = [...view.blocks, ...(view.rail ?? [])]
  const action =
    event.kind === 'action'
      ? blocks.flatMap((b) => b.actions ?? []).find((a) => a.id === event.id)
      : undefined
  if (event.kind === 'action' && !action) {
    throw new Error('Unknown workflow action')
  }
  const fields = blocks.flatMap((b) => b.fields ?? [])
  if (Object.keys(event.values).some((k) => !fields.some((f) => f.id === k))) {
    throw new Error('Unknown workflow field')
  }
  for (const field of fields) {
    const value = Object.hasOwn(event.values, field.id) ? event.values[field.id] : undefined
    if (field.required && action?.submit && !value?.length) {
      throw new Error('Required workflow input')
    }
    if (value === undefined) {
      continue
    }
    if ((field.kind === 'multi') !== Array.isArray(value)) {
      throw new Error('Invalid workflow input')
    }
    const selections = Array.isArray(value) ? value : [value]
    if (
      field.choices &&
      (new Set(selections).size !== selections.length ||
        selections.some((v) => !field.choices?.some((o) => o.id === v)))
    ) {
      throw new Error('Invalid workflow selection')
    }
  }
  return action
}
