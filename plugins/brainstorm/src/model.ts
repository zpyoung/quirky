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
const progress = z.strictObject({
  text: text.optional(),
  progress: text.optional(),
  stage: z.enum(BRAINSTORM_STAGES).optional(),
  interruptible: z.boolean().optional(),
  research: z.enum(['ran', 'skipped']).optional(),
  clear: z.boolean().optional()
})
const pending = z.object({ key: id, step: BrainstormStep })
export const snapshot = z.object({
  v: z.literal(1),
  idea: z.string(),
  stage: z.enum(BRAINSTORM_STAGES).default('context'),
  decisions: z.array(decision).default([]),
  open: pending.optional(),
  interrupted: pending.optional(),
  history: z.array(z.object({ id, text: z.string(), title: z.string() })).default([]),
  threads: z
    .array(
      z.object({
        id,
        step: id,
        block: id,
        resolved: z.boolean(),
        messages: z.array(z.object({ id, author: text, text }))
      })
    )
    .default([]),
  status: progress.default({}),
  research: z.enum(['ran', 'skipped']).optional(),
  mock: z.number().default(0),
  spec: z.boolean().default(false),
  signed: z.boolean().default(false),
  finished: z.boolean().default(false),
  paused: z.boolean().default(false),
  stalls: z.number().default(0),
  warning: z.boolean().default(false),
  edit: id.optional()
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
      const items = z.array(decision).max(96).parse(input)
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
      if (s.kind === 'mock-review' && s.version !== state.mock) {
        throw new Error('Upload the current mock first')
      }
      if (s.kind === 'spec-review' && !state.spec) {
        throw new Error('Upload a spec first')
      }
      if ((s.kind === 'hand-off' || s.kind === 'done') && !state.signed) {
        throw new Error('Sign-off required')
      }
      state.open = { step: s, key }
      state.stage = s.stage
      state.status = {}
      state.stalls = 0
      return { stepId: key }
    }
    default:
      throw new Error('Unknown tool')
  }
}
