import { z } from 'zod'

export const PROFILE_STATE_RECOVERY_FLAG = '--profile-state-recovery'
export const PROFILE_STATE_RECOVERY_RESULT_PREFIX = '[profile-state-recovery] '
/** Desktop variant: applies a startup-dialog choice, then relaunches Quirky normally. */
export const PROFILE_STATE_DESKTOP_RECOVERY_FLAG = '--profile-state-desktop-recovery'

const positiveInteger = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const repairSectionSchema = z
  .object({ domain: z.string(), backupId: z.string().min(1).nullable() })
  .strict()
const selectorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('json'), revision: positiveInteger }).strict(),
  z.object({ kind: z.literal('current-json') }).strict(),
  z.object({ kind: z.literal('current-sqlite') }).strict(),
  z.object({ kind: z.literal('latest-json') }).strict(),
  z.object({ kind: z.literal('sqlite'), backupId: z.string().min(1) }).strict(),
  // Desktop recovery carries the sections the user approved in the startup dialog.
  z
    .object({ kind: z.literal('repair'), sections: z.array(repairSectionSchema).optional() })
    .strict()
])
const offlineSelectorSchema = z.union([
  selectorSchema,
  z.object({ kind: z.literal('repair-preview') }).strict(),
  z.object({ kind: z.literal('divergence-export') }).strict()
])

export const profileStateRecoveryRequestSchema = z
  .object({
    userDataPath: z.string().min(1),
    selector: selectorSchema,
    profileId: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)
      .optional()
  })
  .strict()

export const profileStateOfflineRequestSchema = profileStateRecoveryRequestSchema.extend({
  selector: offlineSelectorSchema
})

const exportsSchema = z.object({
  profileId: z.string(),
  dataFile: z.string(),
  databaseFile: z.string(),
  exportPaths: z.array(z.string()).readonly(),
  backups: z
    .array(z.object({ id: z.string(), path: z.string(), createdAtMs: positiveInteger }))
    .readonly()
})
const rollbackSchema = exportsSchema.extend({
  // Canonical JSON edited outside SQLite has no database revision.
  revision: positiveInteger.nullable(),
  quarantineDirectory: z.string(),
  removedDatabaseFiles: z.array(z.string()).readonly(),
  storage: z.enum(['json', 'sqlite']),
  restoredPath: z.string(),
  backupId: z.string().optional(),
  repairedSections: z
    .array(repairSectionSchema.extend({ backupCreatedAtMs: positiveInteger.optional() }))
    .readonly()
    .optional()
})

const offlineResultSchema = z.union([
  rollbackSchema,
  z.object({
    kind: z.literal('repair-preview'),
    profileId: z.string(),
    revision: positiveInteger,
    sections: z
      .array(repairSectionSchema.extend({ backupCreatedAtMs: positiveInteger.optional() }))
      .readonly()
  }),
  z.object({
    kind: z.literal('divergence-export'),
    profileId: z.string(),
    path: z.string(),
    quarantineDirectory: z.string()
  })
])

export const profileStateRecoveryResponseSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), result: offlineResultSchema }),
  z.object({
    ok: z.literal(false),
    code: z.enum(['invalid_argument', 'runtime_error']),
    message: z.string()
  })
])

export type ProfileStateRecoverySelector = z.infer<typeof selectorSchema>
export type ProfileStateOfflineSelector = z.infer<typeof offlineSelectorSchema>
export type ProfileStateOfflineResult = z.infer<typeof offlineResultSchema>
export type ProfileStateRecoveryRepairSection = z.infer<typeof repairSectionSchema>
export type ProfileStateRecoveryRequest = z.infer<typeof profileStateRecoveryRequestSchema>
export type ProfileStateOfflineRequest = z.infer<typeof profileStateOfflineRequestSchema>
export type ProfileStateRecoveryResponse = z.infer<typeof profileStateRecoveryResponseSchema>
export type ProfileStateExportsResult = z.infer<typeof exportsSchema>
export type ProfileStateRollbackResult = z.infer<typeof rollbackSchema>

export class ProfileStateRecoveryCommandError extends Error {
  constructor(
    readonly code: 'invalid_argument' | 'runtime_error',
    message: string
  ) {
    super(message)
    this.name = 'ProfileStateRecoveryCommandError'
  }
}

export function isProfileStateRecoveryCommandError(
  error: unknown
): error is Error & { code: 'invalid_argument' | 'runtime_error' } {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'invalid_argument' || error.code === 'runtime_error')
  )
}
