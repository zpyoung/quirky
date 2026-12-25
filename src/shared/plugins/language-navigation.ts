import { z } from 'zod'
import { snapshotKey, snapshotWorkspaceId } from './execution-snapshots'
import { projectScope } from './project-catalog'
import { SOURCE_SNAPSHOT_LIMITS, sourceRelativePath } from './source-snapshots'

export const LANGUAGE_NAVIGATION_LIMITS = {
  leasesPerPlugin: 8,
  queriesPerLease: 8,
  overlays: SOURCE_SNAPSHOT_LIMITS.overlays,
  overlayCharacters: SOURCE_SNAPSHOT_LIMITS.fileBytes,
  defaultItems: 100,
  maxItems: 200,
  nameCharacters: 256,
  messageCharacters: 2_000,
  defaultTtlSeconds: 300,
  maxTtlSeconds: 900
} as const

const contentDigest = z.string().regex(/^[a-f0-9]{64}$/)
const count = z.number().int().nonnegative()
const ordinal = z.number().int().min(1).max(100_000_000)
const leaseId = z.uuid()
const leased = { projectKey: projectScope, lease: leaseId }

const overlays = z
  .array(
    z.strictObject({
      relativePath: sourceRelativePath,
      version: snapshotKey,
      content: z.string().max(LANGUAGE_NAVIGATION_LIMITS.overlayCharacters)
    })
  )
  .max(LANGUAGE_NAVIGATION_LIMITS.overlays)
  .refine(
    (rows) => new Set(rows.map((row) => row.relativePath)).size === rows.length,
    'duplicate path'
  )

export const languageNavigationOpenParams = z.strictObject({
  operationId: snapshotKey,
  projectKey: projectScope,
  workspaceId: snapshotWorkspaceId,
  hostId: z.string().min(1).max(256).optional(),
  // Any name parses, so a language this host lacks is answered instead of refused as malformed.
  language: z.string().regex(/^[a-z][a-z0-9+#._-]{0,31}$/),
  configuration: sourceRelativePath.optional(),
  tree: z.enum(['working', 'head', 'base']).default('working'),
  overlays: overlays.default([]),
  ttlSeconds: z
    .number()
    .int()
    .min(30)
    .max(LANGUAGE_NAVIGATION_LIMITS.maxTtlSeconds)
    .default(LANGUAGE_NAVIGATION_LIMITS.defaultTtlSeconds)
})

export const languageNavigationOpenResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('open'),
    lease: leaseId,
    revision: ordinal,
    expiresAt: count,
    workspace: z.strictObject({
      hostId: z.string().min(1).max(256),
      projectKey: projectScope,
      workspaceId: snapshotWorkspaceId,
      kind: z.enum(['git', 'folder'])
    })
  }),
  z.strictObject({ status: z.literal('cancelled') }),
  z.strictObject({
    status: z.literal('unavailable'),
    reason: z.enum([
      'not_found',
      'wrong_host',
      'peer_unsupported',
      'unsupported_language',
      'historical_unsupported',
      'server_missing',
      'too_many_leases',
      'operation_in_use'
    ])
  })
])

const document = z.strictObject({
  relativePath: sourceRelativePath,
  contentDigest,
  overlayVersion: snapshotKey.optional()
})
const question = {
  ...leased,
  operationId: snapshotKey,
  document,
  limit: z
    .number()
    .int()
    .min(1)
    .max(LANGUAGE_NAVIGATION_LIMITS.maxItems)
    .default(LANGUAGE_NAVIGATION_LIMITS.defaultItems)
}
/** Lines and columns count from 1. A column counts UTF-16 units, as editors do. */
const position = z.strictObject({ line: ordinal, column: ordinal })

export const languageNavigationQueryParams = z.discriminatedUnion('kind', [
  z.strictObject({ ...question, kind: z.literal('definition'), position }),
  z.strictObject({ ...question, kind: z.literal('references'), position }),
  z.strictObject({ ...question, kind: z.literal('implementations'), position }),
  z.strictObject({ ...question, kind: z.literal('diagnostics') })
])

const range = z.strictObject({
  startLine: ordinal,
  startColumn: ordinal,
  endLine: ordinal,
  endColumn: ordinal
})
const symbolName = z.string().max(LANGUAGE_NAVIGATION_LIMITS.nameCharacters)

const location = z.discriminatedUnion('origin', [
  z.strictObject({
    origin: z.literal('source'),
    ...document.shape,
    range,
    name: symbolName.optional(),
    symbolKind: symbolName.optional(),
    definition: z.boolean().optional()
  }),
  // Dependencies are left out of source snapshots, so an answer names the package and no file.
  z.strictObject({
    origin: z.literal('dependency'),
    package: symbolName,
    name: symbolName.optional()
  }),
  z.strictObject({ origin: z.literal('standard_library'), name: symbolName.optional() })
])

const diagnostic = z.strictObject({
  severity: z.enum(['error', 'warning', 'suggestion', 'message']),
  code: z.number().int(),
  message: z.string().max(LANGUAGE_NAVIGATION_LIMITS.messageCharacters),
  range
})

/** Why an answer may miss something. An empty list means nothing was known to be missing. */
const partial = z.enum([
  'unresolved_imports',
  'configuration_errors',
  'outside_configuration',
  'overlay_omitted',
  'unreadable_source',
  'file_limit',
  'result_limit'
])

export const languageNavigationQueryResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('ok'),
    kind: z.enum(['definition', 'references', 'implementations', 'diagnostics']),
    revision: ordinal,
    /** Changes whenever any file, buffer or setting behind the answer does. */
    generation: contentDigest,
    configuration: sourceRelativePath.nullable(),
    document,
    locations: z.array(location).max(LANGUAGE_NAVIGATION_LIMITS.maxItems),
    diagnostics: z.array(diagnostic).max(LANGUAGE_NAVIGATION_LIMITS.maxItems),
    omitted: count,
    partial: z.array(partial).max(partial.options.length)
  }),
  z.strictObject({ status: z.literal('stale') }),
  z.strictObject({ status: z.literal('cancelled') }),
  z.strictObject({
    status: z.literal('unavailable'),
    reason: z.enum([
      // One reason for a closed, expired, foreign or invented lease, so none of them can be probed.
      'lease_unavailable',
      'document_unavailable',
      'position_unavailable',
      'configuration_unavailable',
      'unsupported_language',
      'operation_in_use',
      'busy',
      'timed_out',
      'server_missing',
      'server_failed',
      'unreadable'
    ])
  })
])

export const languageNavigationUpdateParams = z.strictObject({ ...leased, overlays })
export const languageNavigationUpdateResult = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('updated'), revision: ordinal, expiresAt: count }),
  z.strictObject({ status: z.literal('unavailable'), reason: z.literal('lease_unavailable') })
])

export const languageNavigationCancelParams = z.strictObject({
  ...leased,
  operationId: snapshotKey
})
export const languageNavigationCancelResult = z.strictObject({ cancelled: z.boolean() })

export const languageNavigationCloseParams = z
  .strictObject({
    projectKey: projectScope,
    lease: leaseId.optional(),
    operationId: snapshotKey.optional()
  })
  .refine(
    (value) => (value.lease === undefined) !== (value.operationId === undefined),
    'name a lease or the operation that opened it'
  )
export const languageNavigationCloseResult = z.strictObject({
  closed: z.boolean(),
  usage: z.strictObject({ answers: count, staleAnswers: count, cancelledQueries: count }).nullable()
})

export type LanguageNavigationOpenRequest = z.infer<typeof languageNavigationOpenParams>
export type LanguageNavigationOpenResult = z.infer<typeof languageNavigationOpenResult>
export type LanguageNavigationQuery = z.infer<typeof languageNavigationQueryParams>
export type LanguageNavigationQueryResult = z.infer<typeof languageNavigationQueryResult>
export type LanguageNavigationUpdateResult = z.infer<typeof languageNavigationUpdateResult>
export type LanguageNavigationCloseResult = z.infer<typeof languageNavigationCloseResult>
export type LanguageOverlay = z.infer<typeof overlays>[number]
export type LanguageLocation = z.infer<typeof location>
export type LanguageDiagnostic = z.infer<typeof diagnostic>
export type LanguagePartialReason = z.infer<typeof partial>
