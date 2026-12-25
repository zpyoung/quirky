import { z } from 'zod'
import { stripUnsafeDisplayCharacters } from '../skill-display-text'
import { ADAPTIVE_LOOP_VERSION, AdaptiveLoopConfigSchema } from './adaptive-objective'
import type { LoopObjectiveDraft } from './adaptive-loop-api'
import { LoopCapsSchema, type LoopCaps } from './loop-types'

const REPLY_LIMIT = 20_000
const COMMAND_LIMIT = 1_000
const CHECK_LIMIT = 10
const CHECK_TIMEOUT_SECONDS = 300

/** What a suggestion can leave out and still be a goal. */
const ADAPTIVE_DRAFT_OPTIONAL_SETTINGS = [
  'target',
  'constraints',
  'maxIterations',
  'maxActiveMinutes',
  'maxCostUsd'
] as const
export type AdaptiveDraftOptionalSetting = (typeof ADAPTIVE_DRAFT_OPTIONAL_SETTINGS)[number]

// a command is shown before it can run, so nothing in it may hide or start a second line
const CommandSchema = z
  .string()
  .trim()
  .min(1)
  .max(COMMAND_LIMIT)
  .refine((command) => !/[\r\n]/.test(command) && stripUnsafeDisplayCharacters(command) === command)
const shownText = (limit: number) =>
  z
    .string()
    .transform((text) => stripUnsafeDisplayCharacters(text).trim())
    .pipe(z.string().min(1).max(limit))
const LabelSchema = shownText(200)
const NamedCommandSchema = z
  .object({ label: LabelSchema.optional(), command: CommandSchema })
  .strict()

const ReplySchema = z
  .object({
    goal: z.enum(['complete', 'improve', 'maintain']),
    checks: z.array(NamedCommandSchema).max(CHECK_LIMIT).optional(),
    metric: z
      .object({
        command: CommandSchema,
        unit: shownText(40),
        label: LabelSchema.optional()
      })
      .strict()
      .optional(),
    better: z.enum(['higher', 'lower']).optional(),
    minimumChange: z.number().optional(),
    healthy: z
      .object({ min: z.number().optional(), max: z.number().optional() })
      .strict()
      .optional(),
    sampleEveryMinutes: z.number().optional(),
    target: z.unknown().optional(),
    constraints: z.unknown().optional(),
    limits: z.unknown().optional()
  })
  .strict()
type Reply = z.infer<typeof ReplySchema>

const LimitsSchema = z
  .object({
    maxIterations: z.unknown().optional(),
    maxActiveMinutes: z.unknown().optional(),
    maxCostUsd: z.unknown().optional()
  })
  .strict()

function jsonOf(reply: string): unknown {
  const text = reply.trim()
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(text)
  try {
    return JSON.parse(fenced?.[1] ?? text)
  } catch {
    return undefined
  }
}

function commandProbe(command: string) {
  return { kind: 'command' as const, command, timeoutSeconds: CHECK_TIMEOUT_SECONDS }
}

function objectiveOf(reply: Reply, target: number | undefined): unknown {
  const metric = reply.metric && { ...reply.metric, timeoutSeconds: CHECK_TIMEOUT_SECONDS }
  switch (reply.goal) {
    case 'complete':
      return {
        kind: 'complete',
        signals: (reply.checks ?? []).map(({ command, label }, index) => ({
          id: `check-${index + 1}`,
          ...(label ? { label } : {}),
          required: true,
          runWhen: 'every-iteration',
          probe: commandProbe(command)
        }))
      }
    case 'improve':
      return {
        kind: 'improve',
        metric,
        direction: reply.better && (reply.better === 'higher' ? 'increase' : 'decrease'),
        minimumChange: reply.minimumChange,
        ...(target === undefined ? {} : { target })
      }
    case 'maintain':
      return {
        kind: 'maintain',
        metric,
        healthy: reply.healthy,
        sampleEveryMinutes: reply.sampleEveryMinutes,
        recovery: { consecutiveSamples: 1 }
      }
  }
}

function capsOf(limits: unknown): LoopCaps {
  const parsed = LimitsSchema.safeParse(limits)
  if (!parsed.success) {
    return {}
  }
  const caps: LoopCaps = {}
  for (const key of ['maxIterations', 'maxActiveMinutes', 'maxCostUsd'] as const) {
    const value = LoopCapsSchema.shape[key].safeParse(parsed.data[key])
    if (value.success && value.data !== undefined) {
      caps[key] = value.data
    }
  }
  return caps
}

/**
 * Reads a model's suggested goal as untrusted text. An unknown member or a missing part of the goal
 * makes the reply unusable; a missing or invalid optional setting is dropped and named.
 */
export function readObjectiveDraftReply(text: string): LoopObjectiveDraft {
  const unusable: LoopObjectiveDraft = { ok: false, reason: 'unusable-reply' }
  const reply = text.length > REPLY_LIMIT ? null : ReplySchema.safeParse(jsonOf(text))
  if (!reply?.success) {
    return unusable
  }
  const { goal } = reply.data
  const target = z.number().safeParse(reply.data.target)
  const constraints = z.array(NamedCommandSchema).max(CHECK_LIMIT).safeParse(reply.data.constraints)
  const caps = capsOf(reply.data.limits)
  const adaptive = AdaptiveLoopConfigSchema.safeParse({
    version: ADAPTIVE_LOOP_VERSION,
    evidenceScope: 'loop',
    objective: objectiveOf(reply.data, target.success ? target.data : undefined),
    ...(constraints.success && constraints.data.length > 0
      ? {
          constraints: constraints.data.map(({ command, label }, index) => ({
            id: `constraint-${index + 1}`,
            ...(label ? { label } : {}),
            probe: commandProbe(command)
          }))
        }
      : {})
  })
  if (!adaptive.success) {
    return unusable
  }
  const missing: Record<AdaptiveDraftOptionalSetting, boolean> = {
    target: goal === 'improve' && !target.success,
    constraints: !adaptive.data.constraints,
    maxIterations: caps.maxIterations === undefined,
    maxActiveMinutes: caps.maxActiveMinutes === undefined,
    maxCostUsd: caps.maxCostUsd === undefined
  }
  return {
    ok: true,
    adaptive: adaptive.data,
    caps,
    notSuggested: ADAPTIVE_DRAFT_OPTIONAL_SETTINGS.filter((setting) => missing[setting])
  }
}
