import { z } from 'zod'
import type {
  HandoffManifest,
  HandoffPolicy,
  HandoffResourceRef
} from '../../packages/plugin-sdk/handoff'
import { LoopCheckpointReferenceSchema } from './loop-checkpoint'
import { staysInWorkspace } from './loop-checkpoint-policy'

export const LOOP_HANDOFF_VERSION = 1

const EffectivePolicySchema = z.enum(['continue', 'handoff', 'evidence-only', 'clean'])
export const LoopHandoffPolicySchema = z.enum([
  ...EffectivePolicySchema.options,
  'adaptive'
]) satisfies z.ZodType<HandoffPolicy>
export type LoopHandoffPolicy = z.infer<typeof LoopHandoffPolicySchema>

const TokenSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
const NameSchema = z
  .string()
  .max(4096)
  // oxlint-disable-next-line no-control-regex -- a name must not carry control characters
  .regex(/^[^\u0000-\u001f\u007f]+$/)
const DigestSchema = z.string().regex(/^[0-9a-f]{64}$/)

/**
 * Opts a loop into choosing what each new worker inherits, in place of `sessionPolicy`. A host
 * without `LOOPS_HANDOFF_RUNTIME_CAPABILITY` rejects the key.
 */
export const LoopHandoffConfigSchema = z
  .object({
    version: z.literal(LOOP_HANDOFF_VERSION),
    policy: LoopHandoffPolicySchema,
    /** Workspace files a new worker is pointed to. With a digest, only that content is passed on. */
    artifacts: z
      .array(
        z
          .object({
            path: NameSchema.max(1000).refine(staysInWorkspace, {
              message: 'Name an artifact by its path inside the workspace'
            }),
            digest: DigestSchema.optional()
          })
          .strict()
      )
      .max(20)
      .optional(),
    /** The verified result new workers build on. Replacement pauses once it stops being current. */
    checkpoint: LoopCheckpointReferenceSchema.optional(),
    resources: z
      .array(
        z
          .object({
            provider: TokenSchema,
            id: NameSchema,
            revision: NameSchema,
            digest: DigestSchema,
            required: z.boolean()
          })
          .strict() satisfies z.ZodType<HandoffResourceRef>
      )
      .max(20)
      .optional()
  })
  .strict()
export type LoopHandoffConfig = z.infer<typeof LoopHandoffConfigSchema>

/**
 * The place of an exact copy in the loop's list, counted from one, or null for any other item. Text
 * about a copy names that place, since it can reach devices that must not see the copy's own name.
 */
export function exactCopyNumber(itemId: string | null): number | null {
  const index = itemId === null ? null : /^resource-(\d+)$/.exec(itemId)?.[1]
  return index ? Number(index) + 1 : null
}

/** `paths` as the new file list. A path already on it keeps the digest someone approved. */
export function handoffArtifacts(
  paths: readonly string[],
  current: LoopHandoffConfig | undefined
): NonNullable<LoopHandoffConfig['artifacts']> {
  return paths.map(
    (path) => current?.artifacts?.find((artifact) => artifact.path === path) ?? { path }
  )
}

const LimitSchema = z
  .object({ limit: z.number().nullable(), spent: z.number().nullable() })
  .strict()

export const HandoffManifestSchema = z
  .object({
    version: z.literal(1),
    id: TokenSchema,
    start: z.enum(['new-attempt', 'resume']),
    policy: z
      .object({
        requested: LoopHandoffPolicySchema,
        effective: EffectivePolicySchema,
        reason: TokenSchema,
        revision: z.number().int()
      })
      .strict(),
    isolation: z
      .object({
        session: z.enum(['same', 'fresh']),
        workspace: z.enum(['same', 'disposable', 'shared']),
        memory: z.enum(['same', 'excluded', 'unverified']),
        gaps: z.array(TokenSchema)
      })
      .strict(),
    input: NameSchema.nullable(),
    checkpoint: z
      .object({ owner: TokenSchema, id: TokenSchema, digest: DigestSchema })
      .strict()
      .nullable(),
    parentAttempt: TokenSchema.nullable(),
    inputs: z.array(
      z
        .object({
          id: TokenSchema,
          kind: TokenSchema,
          group: z.enum(['mandatory', 'evidence', 'context']),
          digest: DigestSchema,
          source: z
            .object({ provider: TokenSchema, id: NameSchema, revision: NameSchema.nullable() })
            .strict()
            .nullable()
        })
        .strict()
    ),
    authority: z
      .object({
        permissions: z.array(TokenSchema),
        approvals: z.array(TokenSchema),
        authors: z.array(TokenSchema)
      })
      .strict(),
    allowance: z
      .object({ attempts: LimitSchema, activeMs: LimitSchema, costUsd: LimitSchema })
      .strict(),
    effects: z.array(
      z
        .object({
          operation: TokenSchema,
          owner: TokenSchema,
          state: z.enum(['unresolved', 'applied']),
          receipt: TokenSchema.nullable()
        })
        .strict()
    ),
    audit: z
      .object({
        previousAttempts: z.array(TokenSchema),
        withheld: z.array(z.object({ id: TokenSchema, reason: TokenSchema }).strict())
      })
      .strict()
  })
  .strict() satisfies z.ZodType<HandoffManifest>
