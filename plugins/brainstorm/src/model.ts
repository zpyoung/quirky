import { z } from 'zod'
import { BrainstormStep, BRAINSTORM_STAGES, validateBrainstormStep } from './brainstorm-steps.ts'
import type { ChatEffect } from '@quirky/plugin-sdk'

const id = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(40)
const text = z.string().trim().min(1).max(4096)
const decision = z.strictObject({
  id,
  stage: z.enum(BRAINSTORM_STAGES),
  area: text,
  label: text,
  value: text,
  status: z.enum(['confirmed', 'assumed', 'open']),
  note: text.optional()
})
// Older releases saved answers without a limit, and those chats must still load.
const savedText = z.string().trim().min(1).max(65536)
const savedDecision = decision.extend({ label: savedText, value: savedText })
const progress = z.strictObject({
  text: text.optional(),
  progress: text.optional(),
  stage: z.enum(BRAINSTORM_STAGES).optional(),
  interruptible: z.boolean().optional(),
  research: z.enum(['ran', 'skipped']).optional(),
  clear: z.boolean().optional()
})
const pin = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,79}$/)
const screen = z.strictObject({
  id,
  title: text.max(256),
  purpose: text,
  states: z.array(id).min(1).max(32),
  skipped_states: z.array(z.strictObject({ state: id, reason: text })).default([]),
  elements: z.array(z.strictObject({ pin, label: text, component: text.nullable() })).max(32)
})
const inventory = z
  .strictObject({
    ui_layer: z.boolean(),
    screens: z.array(screen).min(1).max(24),
    changed: z.array(pin).max(128).default([])
  })
  .refine(
    (value) =>
      new Set(value.screens.map((s) => s.id)).size === value.screens.length &&
      value.screens.every(
        (s) =>
          new Set(s.states).size === s.states.length &&
          new Set(s.elements.map((e) => e.pin)).size === s.elements.length
      ),
    'Duplicate screen, state or pin'
  )
const pending = z.object({
  key: id,
  step: BrainstormStep,
  layout: z.literal('columns').optional()
})
export const snapshot = z.object({
  v: z.literal(1),
  idea: z.string(),
  stage: z.enum(BRAINSTORM_STAGES).default('context'),
  decisions: z.array(savedDecision).default([]),
  open: pending.optional(),
  interrupted: pending.optional(),
  history: z
    .array(z.object({ id, redo: z.boolean().optional(), text: z.string(), title: z.string() }))
    .default([]),
  threads: z
    .array(
      z.object({
        id,
        step: id,
        block: text,
        resolved: z.boolean(),
        messages: z.array(z.object({ id, author: text, text }))
      })
    )
    .default([]),
  status: progress.default({}),
  research: z.enum(['ran', 'skipped']).optional(),
  inventory: inventory.optional(),
  mock: z.number().default(0),
  spec: z.boolean().default(false),
  signed: z.boolean().default(false),
  finished: z.boolean().default(false),
  paused: z.boolean().default(false),
  stalls: z.number().default(0),
  warning: z.boolean().default(false),
  edit: id.optional(),
  guidance: z.string().default('')
})
export type State = z.infer<typeof snapshot>
export function post(
  state: State,
  tool: string,
  input: unknown,
  key: string,
  effects: ChatEffect[]
) {
  switch (tool) {
    case 'status': {
      const next = progress.parse(input)
      if (next.research) {
        state.research = next.research
      }
      if (next.stage) {
        state.stage = next.stage
      }
      state.status = next.clear ? {} : next
      return { stage: state.stage }
    }
    case 'decide': {
      const items = z.array(savedDecision).max(96).parse(input)
      for (const item of items) {
        if (state.decisions.find((d) => d.id === item.id)?.value !== item.value) {
          decision.parse(item)
        }
      }
      if (new Set(items.map((i) => i.id)).size !== items.length) {
        throw new Error('Duplicate decision')
      }
      for (const prior of state.decisions) {
        const next = items.find((i) => i.id === prior.id)
        if (
          prior.status !== 'open' &&
          (!next || next.value !== prior.value || next.status === 'open')
        ) {
          throw new Error('Request an edit-card first')
        }
      }
      state.decisions = items
      return { count: items.length }
    }
    // Quirky answers this itself. It gets here only on a version that can't.
    case 'code-path': {
      return {
        status: 'unavailable',
        reason: 'host_unsupported',
        text: 'This version of Quirky cannot read code paths. Read the source instead.'
      }
    }
    case 'reply': {
      const reply = z
        .strictObject({
          threadId: id,
          text,
          resolve: z.enum(['addressed', 'not-addressed']).optional()
        })
        .parse(input)
      const thread = state.threads.find((t) => t.id === reply.threadId)
      if (!thread) {
        throw new Error('Unknown thread')
      }
      thread.messages.push({ id: key, author: 'Agent', text: reply.text })
      thread.resolved = reply.resolve === 'addressed'
      return { threadId: thread.id }
    }
    case 'inventory': {
      if (state.open || state.signed) {
        throw new Error('Finish the current review first')
      }
      state.inventory = inventory.parse(input)
      return { screens: state.inventory.screens.length }
    }
    case 'spec':
    case 'mock': {
      if (state.open || state.signed) {
        throw new Error('Finish the current review first')
      }
      const content = z.string().min(1).max(524288).parse(input)
      if (tool === 'mock') {
        state.mock += 1
        effects.push({ kind: 'store', id: `mock-${state.mock}`, format: 'html', content })
        return { version: state.mock }
      }
      state.spec = true
      effects.push({ kind: 'store', id: 'spec', format: 'markdown', content })
      return { artifact: 'spec' }
    }
    case 'step': {
      const parsed = validateBrainstormStep(input)
      if (!parsed.ok) {
        throw new Error(parsed.error)
      }
      const s = parsed.step
      if (state.open) {
        if (s.kind !== 'edit-card' || state.interrupted) {
          throw new Error('step-open')
        }
        state.interrupted = state.open
      }
      if (
        s.kind === 'edit-card' &&
        !state.decisions.some((d) => d.id === s.decision_id && d.value === s.from)
      ) {
        throw new Error('Unknown or stale decision')
      }
      if (s.kind === 'edit-card' && s.origin === 'rail' && state.edit !== s.decision_id) {
        throw new Error('No matching edit request')
      }
      if (s.kind === 'mock-review' && s.version !== state.mock) {
        throw new Error('Upload the current mock first')
      }
      if (s.kind === 'spec-review' && !state.spec) {
        throw new Error('Upload a spec first')
      }
      if ((s.kind === 'hand-off' || s.kind === 'done') && !state.signed) {
        throw new Error('Sign-off required')
      }
      if (s.kind === 'edit-card') {
        state.edit = s.decision_id
      }
      if (s.kind === 'questions') {
        s.questions.sort((a, b) => Number(a.type === 'text') - Number(b.type === 'text'))
        state.open = { step: s, key, layout: 'columns' }
      } else {
        state.open = { step: s, key }
      }
      state.stage = s.stage
      state.status = {}
      state.stalls = 0
      return { stepId: key }
    }
    default:
      throw new Error('Unknown tool')
  }
}
