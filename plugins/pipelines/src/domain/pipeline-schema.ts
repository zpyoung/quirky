import type { HandoffPolicy, HandoffResourceRef } from '@quirky/plugin-sdk/handoff'
import type { RefereeMode } from '@quirky/plugin-sdk/referee'
import { z } from 'zod'

export const PIPELINE_ID_REGEX = /^[a-z0-9][a-z0-9_-]{0,63}$/

export const modelFamilySchema = z.enum([
  'claude',
  'openai',
  'gemini',
  'grok',
  'deepseek',
  'qwen',
  'mistral',
  'kimi',
  'unknown'
])

export const castRuleSchema = z.enum(['different-family', 'cheap-tier', 'strong-tier', 'any'])

export const castSelectorSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('agent'),
    agent: z.string().min(1).max(64),
    model: z.string().min(1).max(256).optional(),
    effort: z.string().min(1).max(64).optional()
  }),
  z.strictObject({
    kind: z.literal('rule'),
    rule: castRuleSchema
  })
])

export const stageCastSchema = z.strictObject({
  primary: castSelectorSchema,
  fallbacks: z.array(castSelectorSchema).max(8).default([])
})

export const evidenceGateCheckSchema = z.enum([
  'test-fails-now',
  'fails-at-base-passes-now',
  'tests-pass',
  'draft-pr-open',
  'shell'
])

export const stageGateSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('evidence'),
    check: evidenceGateCheckSchema,
    command: z.string().max(4096).optional(),
    timeoutSeconds: z.number().int().positive().max(3600).default(600),
    attempts: z.number().int().min(1).max(10).default(3),
    failedTestPattern: z.string().max(512).optional()
  }),
  z.strictObject({ kind: z.literal('approval') }),
  z.strictObject({ kind: z.literal('reviewer') }),
  z.strictObject({ kind: z.literal('orchestrator') })
])

export const stageHandoffPolicySchema = z.enum([
  'continue',
  'handoff',
  'evidence-only',
  'clean',
  'adaptive'
]) satisfies z.ZodType<HandoffPolicy>

const handoffName = z
  .string()
  .max(256)
  // oxlint-disable-next-line no-control-regex -- a name must not carry control characters
  .regex(/^[^\u0000-\u001f\u007f]+$/)

export const stageHandoffResourceSchema = z.strictObject({
  provider: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/),
  id: handoffName,
  revision: handoffName,
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  required: z.boolean()
}) satisfies z.ZodType<HandoffResourceRef>
export const stageHandoffResourcesSchema = z.array(stageHandoffResourceSchema).max(20)

/** Opts a stage into choosing what each new agent session inherits, in place of `continueSession`. */
export const stageHandoffSchema = z.strictObject({
  policy: stageHandoffPolicySchema,
  /** Inputs the owner approved at one revision. No later version is ever passed on. */
  resources: stageHandoffResourcesSchema.optional()
})

/**
 * Asks after each failed attempt whether the approach still pays off. `advise` only records the
 * answer, `act` may follow it, and `experiment` may only go on or start a new session.
 */
export const stageRefereeSchema = z.strictObject({
  mode: z.enum(['advise', 'act', 'experiment']) satisfies z.ZodType<RefereeMode>,
  minConfidence: z.number().min(0).max(1).optional(),
  /** Attempts that must follow one new session before the next. */
  cooldown: z.number().int().min(1).max(10).optional()
})

/**
 * Runs this stage's check again when a later required stage would rest on its result and the work,
 * the test or the requirements have changed since.
 */
export const stageRecheckSchema = z.strictObject({
  /** Times each workspace is checked again in one run before the owner is asked. */
  max: z.number().int().min(1).max(10).default(3),
  /** What happens when a result can be neither confirmed nor repeated. */
  unavailable: z.enum(['ask', 'fail']).default('ask')
})

const roundSideSchema = z.strictObject({
  cast: stageCastSchema.nullable().default(null),
  skill: z.string().max(256).nullable().default(null),
  prompt: z.string().max(16384).nullable().default(null),
  continueSession: z.boolean().optional(),
  handoff: stageHandoffSchema.optional()
})

export const stageRoundsSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('check-then-fix'),
    max: z.number().int().min(1).max(10),
    stopOnNoProgress: z.boolean().default(true),
    check: roundSideSchema,
    fix: roundSideSchema
  }),
  z.strictObject({
    mode: z.literal('single-agent'),
    max: z.number().int().min(1).max(10),
    stopOnNoProgress: z.boolean().default(true),
    agent: roundSideSchema
  })
])

export const stageInputRefSchema = z.strictObject({
  stageId: z.string().min(1).max(64),
  output: z.string().min(1).max(128)
})

export const stageOutputSpecSchema = z.strictObject({
  key: z.string().min(1).max(128),
  path: z.string().min(1).max(512)
})

export const stageSkipConditionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('diff-lines-lt'), lines: z.number().int().positive() }),
  z.strictObject({ kind: z.literal('changed-files-match'), glob: z.string().min(1).max(512) }),
  z.strictObject({ kind: z.literal('workspace-kind'), value: z.literal('folder') }),
  z.strictObject({ kind: z.literal('shell'), command: z.string().min(1).max(4096) })
])

export const stageLimitsSchema = z.strictObject({
  softMinutes: z.number().int().positive(),
  hardMinutes: z.number().int().positive(),
  idleMinutes: z.number().int().positive(),
  noProgressMinutes: z.number().int().positive(),
  relaunches: z.number().int().min(0).max(10)
})

export const DEFAULT_STAGE_LIMITS: StageLimits = {
  softMinutes: 30,
  hardMinutes: 60,
  idleMinutes: 10,
  noProgressMinutes: 20,
  relaunches: 2
}

export const pipelineStageSchema = z.strictObject({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(128),
  skill: z.string().max(256).nullable().default(null),
  prompt: z.string().max(16384).nullable().default(null),
  interactive: z.boolean().default(false),
  cast: stageCastSchema.nullable().default(null),
  continueSession: z.boolean().default(false),
  handoff: stageHandoffSchema.optional(),
  referee: stageRefereeSchema.optional(),
  recheck: stageRecheckSchema.optional(),
  gate: stageGateSchema,
  rounds: stageRoundsSchema.nullable().default(null),
  inputs: z.array(stageInputRefSchema).max(32).default([]),
  outputs: z.array(stageOutputSpecSchema).max(32).default([]),
  handoffTemplate: z.string().max(8192).nullable().default(null),
  handoffApproval: z.boolean().default(false),
  skipConditions: z.array(stageSkipConditionSchema).max(16).default([]),
  required: z.boolean().default(false),
  limits: stageLimitsSchema.default(DEFAULT_STAGE_LIMITS)
})

export const pipelineDefinitionSchema = z.strictObject({
  id: z.string().regex(PIPELINE_ID_REGEX, 'must match ^[a-z0-9][a-z0-9_-]{0,63}$'),
  name: z.string().min(1).max(128),
  description: z.string().max(1024).default(''),
  defaultFor: z.array(z.string().min(1).max(64)).max(16).default([]),
  stages: z.array(pipelineStageSchema).min(1).max(32)
})

export type ModelFamily = z.infer<typeof modelFamilySchema>
export type CastRule = z.infer<typeof castRuleSchema>
export type CastSelector = z.infer<typeof castSelectorSchema>
export type StageCast = z.infer<typeof stageCastSchema>
export type EvidenceGateCheck = z.infer<typeof evidenceGateCheckSchema>
export type StageGate = z.infer<typeof stageGateSchema>
export type StageRounds = z.infer<typeof stageRoundsSchema>
export type StageHandoff = z.infer<typeof stageHandoffSchema>
export type StageSkipCondition = z.infer<typeof stageSkipConditionSchema>
export type StageLimits = z.infer<typeof stageLimitsSchema>
export type PipelineStage = z.infer<typeof pipelineStageSchema>
export type PipelineDefinition = z.infer<typeof pipelineDefinitionSchema>

export type ValidationTab =
  | 'meta'
  | 'instructions'
  | 'gate'
  | 'rounds'
  | 'io'
  | 'handoff'
  | 'skip'
  | 'limits'

export type PipelineValidationIssue = {
  stageId?: string
  tab: ValidationTab
  field?: string
  code: string
  message: string
}

/** A gate whose result says something about the workspace's own content. */
export function bindsMemberContent({ gate }: { gate: { kind: string; check?: string } }): boolean {
  if (gate.kind === 'reviewer') {
    return true
  }
  // a reproduction is a claim about the base, and a pull request's state has no binding.
  return (
    gate.kind === 'evidence' && gate.check !== 'test-fails-now' && gate.check !== 'draft-pr-open'
  )
}

export function pipelineUsesRechecks({ stages }: PipelineDefinition): boolean {
  return stages.some(({ recheck }) => recheck !== undefined)
}

function hasInstructions(side?: { skill: string | null; prompt: string | null }): boolean {
  return Boolean(side && (side.skill?.trim() || side.prompt?.trim()))
}

export function validatePipelineDefinition(def: PipelineDefinition): PipelineValidationIssue[] {
  const issues: PipelineValidationIssue[] = []
  const seenIds = new Set<string>()
  const outputsByStage = new Map<string, Set<string>>()

  if (!PIPELINE_ID_REGEX.test(def.id)) {
    issues.push({
      tab: 'meta',
      field: 'id',
      code: 'invalid_id',
      message: `Pipeline id "${def.id}" must be lowercase kebab/snake case.`
    })
  }
  if (!def.name.trim()) {
    issues.push({
      tab: 'meta',
      field: 'name',
      code: 'empty_name',
      message: 'Pipeline name must not be empty.'
    })
  }

  for (const stage of def.stages) {
    const push = (tab: ValidationTab, field: string, code: string, message: string) => {
      issues.push({ stageId: stage.id, tab, field, code, message })
    }
    if (seenIds.has(stage.id)) {
      push('instructions', 'id', 'duplicate_stage_id', `Duplicate stage id "${stage.id}".`)
    } else {
      seenIds.add(stage.id)
    }
    if (!stage.rounds) {
      if (!hasInstructions(stage)) {
        push(
          'instructions',
          'prompt',
          'missing_instructions',
          'Stage must specify a skill or prompt.'
        )
      }
    } else if (stage.rounds.mode === 'check-then-fix') {
      if (!hasInstructions(stage.rounds.check) && !hasInstructions(stage.rounds.fix)) {
        push(
          'rounds',
          'check',
          'missing_round_instructions',
          'check-then-fix rounds require instructions on check or fix.'
        )
      }
    } else if (!hasInstructions(stage.rounds.agent)) {
      push(
        'rounds',
        'agent',
        'missing_round_instructions',
        'single-agent rounds require instructions on agent.'
      )
    }

    if (stage.gate.kind === 'evidence') {
      // A `tests-pass` gate without a command uses each member's own test command.
      if (stage.gate.check === 'shell' && !stage.gate.command?.trim()) {
        push(
          'gate',
          'command',
          'missing_gate_command',
          `Evidence gate "${stage.gate.check}" requires a non-empty command.`
        )
      }
      if (stage.gate.failedTestPattern) {
        try {
          new RegExp(stage.gate.failedTestPattern)
        } catch (error) {
          push(
            'gate',
            'failedTestPattern',
            'invalid_failed_test_pattern',
            error instanceof Error ? error.message : 'Invalid regex'
          )
        }
      }
    }

    if (stage.recheck && (stage.gate.kind !== 'evidence' || !bindsMemberContent(stage))) {
      push(
        'gate',
        'recheck',
        'recheck_without_check',
        'recheck needs a check that reads the work: tests-pass, fails-at-base-passes-now or shell.'
      )
    } else if (stage.recheck && !stage.required) {
      push(
        'gate',
        'recheck',
        'recheck_not_required',
        'recheck needs required: true, because later stages rest only on required stages.'
      )
    }

    if (stage.limits.softMinutes >= stage.limits.hardMinutes) {
      push(
        'limits',
        'softMinutes',
        'invalid_limit_order',
        'limits.softMinutes must be strictly less than limits.hardMinutes.'
      )
    }

    for (const inputRef of stage.inputs) {
      const priorOutputs = outputsByStage.get(inputRef.stageId)
      if (!priorOutputs?.has(inputRef.output)) {
        push(
          'io',
          'inputs',
          'missing_stage_input',
          `Input "${inputRef.stageId}.${inputRef.output}" must reference an output of an earlier stage.`
        )
      }
    }

    const keys = new Set<string>()
    for (const out of stage.outputs) {
      if (keys.has(out.key)) {
        push('io', 'outputs', 'duplicate_output_key', `Duplicate output key "${out.key}".`)
      } else {
        keys.add(out.key)
      }
    }
    outputsByStage.set(stage.id, keys)
  }

  return issues
}

/** Validates cross-library invariants such as unique `defaultFor` claims. */
export function validateLibraryDefaults(
  entries: readonly { id: string; definition: PipelineDefinition | null }[]
): Map<string, PipelineValidationIssue[]> {
  const claimedBy = new Map<string, string[]>()
  for (const entry of entries) {
    if (!entry.definition) {
      continue
    }
    for (const kind of entry.definition.defaultFor) {
      const owners = claimedBy.get(kind) ?? []
      owners.push(entry.id)
      claimedBy.set(kind, owners)
    }
  }
  const issuesById = new Map<string, PipelineValidationIssue[]>()
  for (const [kind, owners] of claimedBy) {
    if (owners.length <= 1) {
      continue
    }
    for (const owner of owners) {
      const list = issuesById.get(owner) ?? []
      list.push({
        tab: 'meta',
        field: 'defaultFor',
        code: 'duplicate_default_for',
        message: `Default issue kind "${kind}" is claimed by multiple pipelines (${owners.join(', ')}).`
      })
      issuesById.set(owner, list)
    }
  }
  return issuesById
}

/** Reports why a pipeline cannot start as a one-off on a folder workspace. */
export function pipelineNeedsGit(definition: PipelineDefinition): boolean {
  return definition.stages.some(
    (stage) =>
      stage.gate.kind === 'evidence' &&
      (stage.gate.check === 'fails-at-base-passes-now' || stage.gate.check === 'draft-pr-open')
  )
}
