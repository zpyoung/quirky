import { z } from 'zod'
import { digestSchema } from '../content-digest'

const count = z.int().nonnegative()
const digest = z.string()

/** Not strict, so a host that adds a field doesn't make every stored generation unreadable. */
const sourceIdentity = z.object({
  hostId: z.string(),
  projectKey: z.string(),
  workspaceId: z.string(),
  kind: z.enum(['git', 'folder']),
  tree: z.enum(['working', 'head', 'base', 'pinned']),
  headCommit: digest.nullable(),
  baseCommit: digest.nullable(),
  manifestDigest: digest
})

/** How much of the workspace the index covers. Counts only, so it never names a hidden file. */
const coverage = z.strictObject({
  /** False when anything that belongs in the index is missing or was only partly read. */
  complete: z.boolean(),
  source: z.object({
    state: z.enum(['complete', 'incomplete']),
    files: count,
    bytes: count,
    omitted: z.record(z.string(), count)
  }),
  modules: z.strictObject({
    indexed: count,
    /** Files with syntax errors, whose facts can be incomplete. */
    partial: count,
    /** Files nobody could parse. Links to them are `unindexed_module`. */
    failed: count
  }),
  /** Captured files in languages this index doesn't read. */
  unsupportedFiles: count,
  configuration: z.strictObject({ files: count, unreadable: count }),
  /** How the names that calls use were resolved. */
  calls: z.strictObject({
    resolved: count,
    outside: count,
    ambiguous: count,
    dynamic: count,
    unresolved: count
  })
})

export const generationRecordSchema = z.strictObject({
  id: digestSchema,
  /** Digest of every module's facts and links. Equal digests mean equal indexes. */
  contentDigest: digestSchema,
  source: sourceIdentity,
  within: z.string().nullable(),
  /** Opens the same tree again, for as long as the host still knows it. */
  pin: z.string().optional(),
  /** `syntax` means no language service took part. */
  semantics: z.literal('syntax'),
  extractorVersion: count,
  schemaVersion: count,
  publishedAt: count,
  coverage
})

export type SourceIdentity = z.infer<typeof sourceIdentity>
export type CallCounts = z.infer<typeof coverage>['calls']
export type GenerationRecord = z.infer<typeof generationRecordSchema>

/** One line of indexes: the same workspace seen the same way over time. */
export type PartitionKey = {
  hostId: string
  projectKey: string
  workspaceId: string
  /** Tree, base commit, folder and whether unsaved buffers take part. */
  view: string
}
