import type { HandoffManifest } from '@quirky/plugin-sdk/handoff'
import { z } from 'zod'
import { pipelineToken, sha256Hex } from './pipelines-exports-v1'

const name = z.string().min(1).max(4096)
const effectivePolicy = z.enum(['continue', 'handoff', 'evidence-only', 'clean'])
const limit = z.strictObject({ limit: z.number().nullable(), spent: z.number().nullable() })

/** The plugin SDK's handoff manifest, version 1. It holds digests and IDs, never the material. */
export const handoffManifestSchema = z.strictObject({
  version: z.literal(1),
  id: pipelineToken,
  start: z.enum(['new-attempt', 'resume']),
  policy: z.strictObject({
    requested: z.enum([...effectivePolicy.options, 'adaptive']),
    effective: effectivePolicy,
    reason: pipelineToken,
    revision: z.number().int().positive()
  }),
  isolation: z.strictObject({
    session: z.enum(['same', 'fresh']),
    workspace: z.enum(['same', 'disposable', 'shared']),
    memory: z.enum(['same', 'excluded', 'unverified']),
    gaps: z.array(pipelineToken)
  }),
  input: name.nullable(),
  checkpoint: z
    .strictObject({ owner: pipelineToken, id: pipelineToken, digest: sha256Hex })
    .nullable(),
  parentAttempt: pipelineToken.nullable(),
  inputs: z.array(
    z.strictObject({
      id: pipelineToken,
      kind: pipelineToken,
      group: z.enum(['mandatory', 'evidence', 'context']),
      digest: sha256Hex,
      source: z
        .strictObject({ provider: pipelineToken, id: name, revision: name.nullable() })
        .nullable()
    })
  ),
  authority: z.strictObject({
    permissions: z.array(pipelineToken),
    approvals: z.array(pipelineToken),
    authors: z.array(pipelineToken)
  }),
  allowance: z.strictObject({ attempts: limit, activeMs: limit, costUsd: limit }),
  effects: z.array(
    z.strictObject({
      operation: pipelineToken,
      owner: pipelineToken,
      state: z.enum(['unresolved', 'applied']),
      receipt: pipelineToken.nullable()
    })
  ),
  audit: z.strictObject({
    previousAttempts: z.array(pipelineToken),
    withheld: z.array(z.strictObject({ id: pipelineToken, reason: pipelineToken }))
  })
}) satisfies z.ZodType<HandoffManifest>
