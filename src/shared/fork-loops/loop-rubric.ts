import { z } from 'zod'
import { snapshotRelativePath } from '../plugins/execution-snapshots'
import { isUtf8ByteLengthWithinLimit } from '../utf8-byte-limits'
import { RubricDefinitionSchema, RubricTokenSchema } from './rubric-assessment'

const LOOP_RUBRIC_ARTIFACT_LIMIT = 16
// every loop snapshot carries the config, and the anchors alone could reach 120,000 characters
const LOOP_RUBRIC_MAX_BYTES = 32 * 1024
export const LOOP_RUBRIC_TOO_LARGE = 'The rubric is larger than 32 KiB'

/** The kind decides the source, so a file a worker wrote can't be selected as a test report. */
export const LoopRubricArtifactSchema = z.discriminatedUnion('kind', [
  z.object({ id: RubricTokenSchema, kind: z.literal('text'), path: snapshotRelativePath }).strict(),
  z
    .object({ id: RubricTokenSchema, kind: z.literal('screenshot'), path: snapshotRelativePath })
    .strict(),
  z.object({ id: RubricTokenSchema, kind: z.literal('test-report') }).strict(),
  z.object({ id: RubricTokenSchema, kind: z.literal('diff') }).strict()
])
export type LoopRubricArtifact = z.infer<typeof LoopRubricArtifactSchema>

export const LoopRubricSchema = z
  .object({
    rubric: RubricDefinitionSchema,
    /** What the work must achieve. Absent means the loop's own prompt or queue item. */
    requirements: z
      .string()
      .refine((text) => text.trim() !== '')
      .optional(),
    artifacts: z.array(LoopRubricArtifactSchema).min(1).max(LOOP_RUBRIC_ARTIFACT_LIMIT),
    // with two samples, one unknown answer could never become a majority
    maxSamples: z.union([z.literal(1), z.literal(3)]),
    pairwise: z.boolean()
  })
  .strict()
  .superRefine((value, context) => {
    if (new Set(value.artifacts.map(({ id }) => id)).size !== value.artifacts.length) {
      context.addIssue({
        code: 'custom',
        path: ['artifacts'],
        message: 'Artifact IDs must be unique'
      })
    }
    for (const [index, { id, evidence, artifacts: named }] of value.rubric.criteria.entries()) {
      const judged = value.artifacts.filter((artifact) => named?.includes(artifact.id) ?? true)
      const unusable = named?.filter(
        (name) =>
          !judged.some((artifact) => artifact.id === name && evidence.includes(artifact.kind))
      )
      if (unusable && unusable.length > 0) {
        context.addIssue({
          code: 'custom',
          path: ['rubric', 'criteria', index, 'artifacts'],
          message: `${id} names ${unusable.join(', ')}, which is not a selected artifact of a kind it asks for`
        })
        continue
      }
      const missing = evidence.filter((kind) => !judged.some((artifact) => artifact.kind === kind))
      if (missing.length > 0) {
        context.addIssue({
          code: 'custom',
          path: ['rubric', 'criteria', index, 'evidence'],
          message: `No artifact supplies ${missing.join(', ')} for ${id}, so it could never pass`
        })
      }
    }
    if (!isUtf8ByteLengthWithinLimit(JSON.stringify(value), LOOP_RUBRIC_MAX_BYTES)) {
      context.addIssue({ code: 'custom', message: LOOP_RUBRIC_TOO_LARGE })
    }
  })
export type LoopRubric = z.infer<typeof LoopRubricSchema>
