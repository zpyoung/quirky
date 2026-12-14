import { z } from 'zod'

export const BRAINSTORM_STAGES = [
  'context',
  'gray-areas',
  'questions',
  'approaches',
  'ux-review',
  'design',
  'spec',
  'hand-off'
] as const
export type Stage = (typeof BRAINSTORM_STAGES)[number]

export const BRAINSTORM_STEP_KINDS = [
  'questions',
  'approaches',
  'mock-review',
  'design-section',
  'spec-review',
  'edit-card',
  'hand-off',
  'done'
] as const
export type BrainstormStepKind = (typeof BRAINSTORM_STEP_KINDS)[number]

export const BRAINSTORM_PREVIEW_HTML_MAX_BYTES = 64 * 1024
export const BRAINSTORM_STEP_MAX_BYTES = 512 * 1024

const ID_PATTERN = /^[a-z0-9-]{1,40}$/
const ID_MESSAGE = 'must match [a-z0-9-]{1,40}'

function wanting(message: string) {
  return (issue: z.core.$ZodRawIssue) => (issue.input === undefined ? 'is required' : message)
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

const Text = z
  .string({ error: wanting('must be a non-empty string') })
  .refine((value) => value.trim() !== '', 'must be a non-empty string')
const OptionalText = z.string({ error: 'must be a string' }).optional()
const Id = z.string({ error: wanting(ID_MESSAGE) }).regex(ID_PATTERN, ID_MESSAGE)
const Flag = z.boolean({ error: wanting('must be true or false') })
const Count = (minimum: number, message: string) =>
  z
    .number({ error: wanting('must be an integer') })
    .int('must be an integer')
    .min(minimum, message)

function enumOf<const T extends readonly [string, ...string[]]>(values: T) {
  const message = `must be one of ${values.join(', ')}`
  return z.enum(values, { error: wanting(message) })
}

/** Mermaid source only: markup belongs in the sibling HTML field, which is sandboxed. */
function diagram(htmlKey: string) {
  return OptionalText.refine(
    (value) => value === undefined || !value.trimStart().startsWith('<'),
    `is Mermaid source only; put HTML in ${htmlKey}`
  )
}

function itemCountMessage(length: number, lo: number, hi: number | undefined): string {
  const want = hi === undefined ? `at least ${lo}` : hi === lo ? `${lo}` : `${lo} to ${hi}`
  return `must have ${want} item(s), got ${length}`
}

function list<T extends z.ZodType>(item: T, lo: number, hi?: number) {
  return z.array(item, { error: wanting('must be a list') }).superRefine((items, ctx) => {
    if (items.length < lo || (hi !== undefined && items.length > hi)) {
      ctx.addIssue({ code: 'custom', message: itemCountMessage(items.length, lo, hi) })
    }
  })
}

function listWithIds<T extends z.ZodType<{ id: string }>>(item: T, lo: number, hi?: number) {
  return z.array(item, { error: wanting('must be a list') }).superRefine((items, ctx) => {
    if (items.length < lo || (hi !== undefined && items.length > hi)) {
      ctx.addIssue({ code: 'custom', message: itemCountMessage(items.length, lo, hi) })
      return
    }
    const seen = new Set<string>()
    items.forEach((each, index) => {
      if (seen.has(each.id)) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'id'],
          message: `id '${each.id}' is used twice`
        })
      }
      seen.add(each.id)
    })
  })
}

const PreviewHtml = OptionalText.refine(
  (value) => value === undefined || byteLength(value) <= BRAINSTORM_PREVIEW_HTML_MAX_BYTES,
  'must be at most 64 KiB'
)

const Option = z.strictObject({
  id: Id,
  label: Text,
  description: OptionalText,
  preview_html: PreviewHtml
})

const questionFields = {
  id: Id,
  prompt: Text,
  header: OptionalText,
  content_html: OptionalText,
  diagram: diagram('content_html')
}

const ChoiceQuestion = z
  .strictObject({
    ...questionFields,
    type: z.enum(['single', 'multi']),
    recommended: OptionalText,
    options: listWithIds(Option, 2, 4)
  })
  .superRefine((question, ctx) => {
    const { recommended } = question
    if (recommended && !question.options.some((option) => option.id === recommended)) {
      ctx.addIssue({
        code: 'custom',
        path: ['recommended'],
        message: "must be the id of one of the question's options"
      })
    }
  })

/** A text question takes no `options` or `recommended`; either one is an unknown field. */
const TextQuestion = z.strictObject({ ...questionFields, type: z.literal('text') })

const Question = z.discriminatedUnion('type', [ChoiceQuestion, TextQuestion], {
  error: 'must be one of single, multi, text'
})

const Source = z.strictObject({
  title: Text,
  url: Text.refine((value) => /^https?:\/\//.test(value), 'must start with http:// or https://')
})

const Approach = z.strictObject({
  id: Id,
  title: Text,
  summary_md: Text,
  recommended: Flag,
  pros: z.array(Text, { error: wanting('must be a list') }).default([]),
  cons: z.array(Text, { error: wanting('must be a list') }).default([]),
  sources: z.array(Source, { error: wanting('must be a list') }).default([])
})

const DesignSection = z
  .strictObject({
    id: Id,
    title: Text,
    body_md: OptionalText,
    body_html: OptionalText,
    diagram: diagram('body_html')
  })
  .superRefine((section, ctx) => {
    if (!section.body_md && !section.body_html) {
      ctx.addIssue({ code: 'custom', message: 'needs body_md or body_html' })
    }
  })

const SpecSection = z.strictObject({ id: Id, title: Text, body_md: Text })

const Invalidated = z.strictObject({ label: Text, step_id: OptionalText })

const HandOffChoice = z.strictObject({
  id: Id,
  label: Text,
  description: Text,
  recommended: Flag
})

function exactlyOneRecommended(noun: string) {
  return (items: readonly { recommended: boolean }[], ctx: z.RefinementCtx) => {
    const count = items.filter((each) => each.recommended).length
    if (count !== 1) {
      ctx.addIssue({
        code: 'custom',
        message: `exactly one ${noun} must be recommended, got ${count}`
      })
    }
  }
}

const Changed = z.strictObject({
  summary: Text,
  blocks: z.array(Text, { error: wanting('must be a list') })
})

const commonFields = {
  v: z.literal(1, { error: 'must be the integer 1' }),
  stage: enumOf(BRAINSTORM_STAGES),
  title: Text,
  intro_md: OptionalText,
  changed: Changed.optional()
}

const StepQuestions = z.strictObject({
  ...commonFields,
  kind: z.literal('questions'),
  questions: listWithIds(Question, 1, 4)
})

const StepApproaches = z.strictObject({
  ...commonFields,
  kind: z.literal('approaches'),
  approaches: listWithIds(Approach, 2, 3).superRefine(exactlyOneRecommended('approach'))
})

const StepMockReview = z.strictObject({
  ...commonFields,
  kind: z.literal('mock-review'),
  version: Count(1, 'must be at least 1')
})

const StepDesignSection = z
  .strictObject({
    ...commonFields,
    kind: z.literal('design-section'),
    index: Count(1, 'must be at least 1'),
    total: Count(1, 'must be at least index'),
    sections: listWithIds(DesignSection, 1, 3)
  })
  .superRefine((step, ctx) => {
    if (step.total < step.index) {
      ctx.addIssue({ code: 'custom', path: ['total'], message: 'must be at least index' })
    }
  })

const StepSpecReview = z.strictObject({
  ...commonFields,
  kind: z.literal('spec-review'),
  format: z.literal('markdown', { error: wanting('must be markdown') }),
  sections: listWithIds(SpecSection, 1)
})

const StepEditCard = z.strictObject({
  ...commonFields,
  kind: z.literal('edit-card'),
  decision_id: Id,
  from: Text,
  to: Text,
  invalidates: list(Invalidated, 0),
  origin: enumOf(['rail', 'chat'])
})

const StepHandOff = z.strictObject({
  ...commonFields,
  kind: z.literal('hand-off'),
  choices: listWithIds(HandOffChoice, 2, 3).superRefine(exactlyOneRecommended('choice'))
})

const StepDone = z.strictObject({
  ...commonFields,
  kind: z.literal('done'),
  message_md: Text
})

/** One step an agent posts to the owner. Validate untrusted input with `validateBrainstormStep`,
 *  which adds the size limits and quirk-compatible field paths. */
export const BrainstormStep = z.discriminatedUnion(
  'kind',
  [
    StepQuestions,
    StepApproaches,
    StepMockReview,
    StepDesignSection,
    StepSpecReview,
    StepEditCard,
    StepHandOff,
    StepDone
  ],
  { error: `must be one of ${BRAINSTORM_STEP_KINDS.join(', ')}` }
)
export type BrainstormStep = z.infer<typeof BrainstormStep>
export type BrainstormStepOf<K extends BrainstormStepKind> = Extract<BrainstormStep, { kind: K }>
export type BrainstormQuestion = BrainstormStepOf<'questions'>['questions'][number]
export type BrainstormApproach = BrainstormStepOf<'approaches'>['approaches'][number]

export type BrainstormStepValidation =
  | { ok: true; step: BrainstormStep }
  | { ok: false; error: string; field: string }

function fieldPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>(
    (joined, segment) =>
      typeof segment === 'number'
        ? `${joined}[${segment}]`
        : `${joined}${joined === '' ? '' : '.'}${String(segment)}`,
    ''
  )
}

function refusal(field: string, message: string): BrainstormStepValidation {
  return { ok: false, error: `${field || 'step'}: ${message}`, field }
}

function serializedBytes(raw: unknown): number | null {
  try {
    return byteLength(JSON.stringify(raw))
  } catch {
    return null
  }
}

/**
 * The single gate a step passes before it can reach the owner. Rejects anything outside the
 * `v: 1` contract and names the first offending field in the path format quirk's companion uses
 * (`questions[0].options`), so an agent can fix the step from the message alone.
 */
export function validateBrainstormStep(raw: unknown): BrainstormStepValidation {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return refusal('', 'step must be a JSON object')
  }
  if (!('v' in raw) || raw.v !== 1) {
    return refusal('v', 'must be the integer 1')
  }
  const bytes = serializedBytes(raw)
  if (bytes === null || bytes > BRAINSTORM_STEP_MAX_BYTES) {
    return refusal('', 'step must be serializable JSON of at most 512 KiB')
  }
  const parsed = BrainstormStep.safeParse(raw)
  if (parsed.success) {
    return { ok: true, step: parsed.data }
  }
  const issue = parsed.error.issues[0]
  if (!issue) {
    return refusal('', 'step is invalid')
  }
  if (issue.code === 'unrecognized_keys') {
    return refusal(fieldPath([...issue.path, issue.keys[0] ?? '']), 'unknown field')
  }
  return refusal(fieldPath(issue.path), issue.message)
}
