import { z } from 'zod'
import { openEnum } from '../zod-salvage'
import type { PipelineGateRepoOverride, StageGate } from './workstream-pipeline-types'

export const EVIDENCE_GATE_CHECK_VALUES = [
  'test-fails-now',
  'fails-at-base-passes-now',
  'tests-pass',
  'draft-pr-open',
  'shell'
] as const
export const REPO_GATE_OVERRIDE_CHECK_VALUES = ['shell', 'tests-pass', 'draft-pr-open'] as const
export const REPO_GATE_OVERRIDE_SOURCE_VALUES = [
  'owner-local-config',
  'approved-shared-config'
] as const

function obj<T extends z.ZodRawShape>(strict: boolean, shape: T) {
  return strict ? z.strictObject(shape) : z.looseObject(shape)
}

export function buildRepoGateOverrideSchema(
  strict: boolean
): z.ZodType<PipelineGateRepoOverride, unknown> {
  return obj(strict, {
    repoId: z.string(),
    check: strict
      ? z.enum(REPO_GATE_OVERRIDE_CHECK_VALUES).optional()
      : openEnum(REPO_GATE_OVERRIDE_CHECK_VALUES, undefined).optional(),
    command: z.string().optional(),
    timeoutSeconds: z.number().int().min(1).max(86400).optional(),
    authorization: obj(strict, {
      source: strict
        ? z.enum(REPO_GATE_OVERRIDE_SOURCE_VALUES)
        : openEnum(REPO_GATE_OVERRIDE_SOURCE_VALUES, 'owner-local-config'),
      payloadSha256: z.string()
    })
  })
}

export function buildStageGateSchema(strict: boolean): z.ZodType<StageGate, unknown> {
  const repoGateOverride = buildRepoGateOverrideSchema(strict)
  return z.discriminatedUnion('kind', [
    obj(strict, {
      kind: z.literal('evidence'),
      check: strict
        ? z.enum(EVIDENCE_GATE_CHECK_VALUES)
        : openEnum(EVIDENCE_GATE_CHECK_VALUES, 'shell'),
      command: z.string().optional(),
      timeoutSeconds: z.number().int().min(1).default(600),
      attempts: z.number().int().min(1).default(3),
      failedTestPattern: z.string().optional(),
      repoGateOverrides: z.array(repoGateOverride).optional()
    }),
    obj(strict, { kind: z.literal('approval') }),
    obj(strict, { kind: z.literal('reviewer') }),
    obj(strict, { kind: z.literal('orchestrator') })
  ])
}
