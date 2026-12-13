// The pipeline store and run references a pipeline proposal plans and writes through, and the one
// payload shape every pipeline operation and rollback shares.

import { z } from 'zod'
import { isValidPipelineId } from '../../shared/fork-workstreams/pipeline-yaml'
import type { PipelineRun } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { PipelineDefaultReplacement, PipelineStore } from '../fork-workstreams/pipeline-store'

export type MercuryPipelinePort = {
  store: Pick<
    PipelineStore,
    'list' | 'snapshot' | 'archived' | 'writeAt' | 'archiveAt' | 'unarchiveAt'
  >
  /** Every workstream's pipeline run, for the references a change shows. */
  runs(): Promise<{ workstreamId: string; run: PipelineRun }[]>
}

/** What a pipeline write applies; every pipeline operation and rollback has this shape. */
export type PipelineChange =
  /** `before` is the text at the base revision, so a resumed apply can still name its rollback. */
  | { action: 'write'; rawYaml: string; before: string | null }
  | { action: 'archive'; replacement: PipelineDefaultReplacement | null }
  | { action: 'unarchive'; replacement: PipelineDefaultReplacement | null }

export const PipelineId = z
  .string()
  .min(1)
  .refine(isValidPipelineId, 'A pipeline id is lowercase letters, digits and dashes.')
const replacementSchema = z
  .object({ id: PipelineId, revision: z.string(), rawYaml: z.string() })
  .strict()
export const pipelineChangeSchema = z.discriminatedUnion('action', [
  z
    .object({ action: z.literal('write'), rawYaml: z.string(), before: z.string().nullable() })
    .strict(),
  z.object({ action: z.literal('archive'), replacement: replacementSchema.nullable() }).strict(),
  z.object({ action: z.literal('unarchive'), replacement: replacementSchema.nullable() }).strict()
])
