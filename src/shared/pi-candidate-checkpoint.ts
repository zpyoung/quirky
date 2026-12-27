// What a Pi-Bolt task's candidate checkpoints carry between the host that owns the files and the
// clients that show them. A candidate is a workspace state the host pinned while a chat ran; taking
// one back changes files only. It never moves the conversation, and it never gives time or money
// back: no field here names a chat position or a budget, because none may be restored.

import { z } from 'zod'
import { openEnum } from './zod-salvage'

const TimestampMsSchema = z.number().int().nonnegative()
const SeqSchema = z.number().int().min(1)

/** Names one candidate exactly. It stops matching when its files are let go, or when any candidate
 *  of the same objective revision has been restored since (the epoch moves). */
export const PiCandidateReferenceSchema = z
  .object({
    version: z.literal(1),
    sessionId: z.string().min(1),
    workspaceId: z.string().min(1),
    objectiveRevision: z.string().min(1),
    candidate: SeqSchema,
    /** The git tree the candidate pins; null where safe restore is unavailable (a plain folder). */
    input: z.string().nullable(),
    /** Restores of this objective revision so far. Evidence measured under a lower epoch is stale. */
    epoch: z.number().int().nonnegative()
  })
  .strict()
export type PiCandidateReference = z.infer<typeof PiCandidateReferenceSchema>

/** Evidence, measured on the host or by a check it ran, that one workspace state passed. An agent's
 *  own claim is not evidence: without a passed reference bound to this candidate's input digest,
 *  a candidate never becomes the best verified one. */
export const PiCandidateVerificationSchema = z
  .object({
    /** What was run, by a name a person can look up (a check run, a CI run). */
    ref: z.string().min(1),
    status: z.enum(['passed', 'failed']),
    /** The workspace digest the evidence measured; it must match the candidate's to promote it. */
    input: z.string().nullable(),
    at: TimestampMsSchema
  })
  .strict()
export type PiCandidateVerification = z.infer<typeof PiCandidateVerificationSchema>

export const PiCandidateRoleSchema = z.enum(['baseline', 'current', 'best'])
export type PiCandidateRole = z.infer<typeof PiCandidateRoleSchema>

/** Whether this candidate's files can still be taken back, and why not when they cannot. A plain
 *  folder, a workspace below its repository root, and let-go files are view-only. */
export const PiCandidateRecoverySchema = z
  .object({ state: z.enum(['full', 'none']), reasons: z.array(z.string()) })
  .strict()
export type PiCandidateRecovery = z.infer<typeof PiCandidateRecoverySchema>

export const PiCandidateViewSchema = z
  .object({
    reference: PiCandidateReferenceSchema,
    at: TimestampMsSchema,
    roles: z.array(PiCandidateRoleSchema),
    /** The candidate this one was taken back to, when its files came from a restore. */
    restoredFrom: SeqSchema.nullable(),
    verification: PiCandidateVerificationSchema.nullable(),
    recovery: PiCandidateRecoverySchema
  })
  .strict()
export type PiCandidateView = z.infer<typeof PiCandidateViewSchema>

export const PiCandidateRestoreRecordSchema = z
  .object({
    seq: SeqSchema,
    candidate: SeqSchema,
    at: TimestampMsSchema,
    state: z.enum(['applying', 'applied', 'put-back']),
    files: z.array(z.string()),
    reason: z.string().nullable(),
    /** Files someone changed meanwhile and a failed restore left as they are. */
    differs: z.array(z.string())
  })
  .strict()
export type PiCandidateRestoreRecord = z.infer<typeof PiCandidateRestoreRecordSchema>

export const PiCandidateListSchema = z
  .object({
    candidates: z.array(PiCandidateViewSchema),
    restores: z.array(PiCandidateRestoreRecordSchema),
    epoch: z.number().int().nonnegative()
  })
  .strict()
export type PiCandidateList = z.infer<typeof PiCandidateListSchema>

/** One file a restore to a candidate would touch, as it stands at preview time. */
export const PiCandidatePreviewFileSchema = z
  .object({
    path: z.string(),
    change: z.enum(['replace', 'create', 'remove']),
    /** `pi` when Pi's own edit tools provably changed the file since the candidate; otherwise the
     *  host cannot say who did, and the file needs the person's explicit say-so. */
    owner: z.enum(['pi', 'unknown']),
    state: z.enum(['ready', 'needs-consent', 'blocked']),
    reason: z.string().nullable(),
    /** Digest of what the file holds now; restoring replaces it, and a rescue copy keeps it. */
    beforeDigest: z.string().nullable(),
    /** Digest of what the candidate holds there; null when the candidate has no file there. */
    afterDigest: z.string().nullable()
  })
  .strict()
export type PiCandidatePreviewFile = z.infer<typeof PiCandidatePreviewFileSchema>

const REFUSALS = [
  'gone',
  'view-only',
  'busy',
  'changed',
  'unsaved',
  'unavailable',
  'write-failed',
  'interrupted',
  'stale-objective',
  'unrecognized'
] as const
/** `changed`: not what the preview showed, files included. `unsaved`: an editor holds text nobody
 *  saved. `stale-objective`: the revision named is not the host's current objective revision for
 *  this chat. `unrecognized`: a reason from a newer host. */
export type PiCandidateRefusal = (typeof REFUSALS)[number]
const Refusal = openEnum(REFUSALS, 'unrecognized')

export type PiCandidatePreview =
  | {
      ok: true
      /** Send back to restore; it stops matching once any listed file, owner or epoch changes. */
      previewId: string
      reference: PiCandidateReference
      files: PiCandidatePreviewFile[]
      /** From the files as they are to the candidate's, over the listed paths. */
      diff: string
      diffTruncated: boolean
      /** Files whose current content a restore would lose (a rescue copy keeps it). */
      losses: string[]
      /** Files changed by someone Quirky cannot name, since the candidate. */
      outstanding: string[]
      recovery: PiCandidateRecovery
    }
  | { ok: false; reason: PiCandidateRefusal }

export const PiCandidatePreviewSchema: z.ZodType<PiCandidatePreview> = z.discriminatedUnion('ok', [
  z
    .object({
      ok: z.literal(true),
      previewId: z.string(),
      reference: PiCandidateReferenceSchema,
      files: z.array(PiCandidatePreviewFileSchema),
      diff: z.string(),
      diffTruncated: z.boolean(),
      losses: z.array(z.string()),
      outstanding: z.array(z.string()),
      recovery: PiCandidateRecoverySchema
    })
    .strict(),
  z.object({ ok: z.literal(false), reason: Refusal }).strict()
])

export type PiCandidateRestoreOutcome = {
  path: string
  state: 'restored' | 'left-alone'
  reason?: PiCandidateRefusal
}

export type PiCandidateRestoreResult =
  | { ok: true; files: PiCandidateRestoreOutcome[] }
  | { ok: false; reason: PiCandidateRefusal; path?: string; differs?: string[] }

export const PiCandidateRestoreOutcomeSchema: z.ZodType<PiCandidateRestoreOutcome> = z.object({
  path: z.string(),
  state: z.enum(['restored', 'left-alone']),
  reason: Refusal.optional()
})

export const PiCandidateRestoreResultSchema: z.ZodType<PiCandidateRestoreResult> =
  z.discriminatedUnion('ok', [
    z
      .object({
        ok: z.literal(true),
        files: z.array(PiCandidateRestoreOutcomeSchema)
      })
      .strict(),
    z
      .object({
        ok: z.literal(false),
        reason: Refusal,
        path: z.string().optional(),
        differs: z.array(z.string()).optional()
      })
      .strict()
  ])

export type PiCandidateRecordResult =
  | { ok: true; candidate: PiCandidateView }
  | { ok: false; reason: PiCandidateRefusal }

/** One disposable copy of a candidate's files, made by the host outside the workspace. The
 *  workspace itself is never touched to make one, and cleaning it up changes nothing either. */
export const PiCandidateExportViewSchema = z
  .object({
    id: z.string().min(1),
    candidate: SeqSchema,
    /** Where the copy sits on the host that owns the files. */
    path: z.string().min(1),
    at: TimestampMsSchema,
    cleanedAt: TimestampMsSchema.nullable()
  })
  .strict()
export type PiCandidateExportView = z.infer<typeof PiCandidateExportViewSchema>

export type PiCandidateExportResult =
  | { ok: true; export: PiCandidateExportView }
  | { ok: false; reason: PiCandidateRefusal }

export const PiCandidateExportResultSchema: z.ZodType<PiCandidateExportResult> =
  z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), export: PiCandidateExportViewSchema }).strict(),
    z.object({ ok: z.literal(false), reason: Refusal }).strict()
  ])

export const PiCandidateExportsSchema = z
  .object({ exports: z.array(PiCandidateExportViewSchema) })
  .strict()
export type PiCandidateExports = z.infer<typeof PiCandidateExportsSchema>

export type PiCandidateExportCleanupResult =
  | { ok: true }
  | { ok: false; reason: PiCandidateRefusal }

export const PiCandidateExportCleanupResultSchema: z.ZodType<PiCandidateExportCleanupResult> =
  z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true) }).strict(),
    z.object({ ok: z.literal(false), reason: Refusal }).strict()
  ])

export const PiCandidateRecordResultSchema: z.ZodType<PiCandidateRecordResult> =
  z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), candidate: PiCandidateViewSchema }).strict(),
    z.object({ ok: z.literal(false), reason: Refusal }).strict()
  ])

/** One explicit workspace-relative path an owner allowed an objective to work in. A path names
 *  itself or the directory prefix it stands for; never absolute, never escaping the workspace. */
export const ObjectiveAllowedPathSchema = z
  .string()
  .min(1)
  .max(200)
  .refine(
    (value) => normalizeObjectiveAllowedPath(value) !== null,
    'Allowed paths must be workspace-relative'
  )

export const ObjectiveAllowedPathsSchema = z.array(ObjectiveAllowedPathSchema).max(64)

/** The normalized form of one owner-set allowed path, or null when it cannot name a
 *  workspace-relative path or directory prefix. */
export function normalizeObjectiveAllowedPath(value: string): string | null {
  // No conversion: a backslash or edge whitespace is part of a host filename, and rewriting
  // it would authorize a different path than the owner named. Only trailing-slash directory
  // notation is folded, because 'src/' and 'src' name the same prefix here.
  if (value !== value.trim() || value.includes('\\')) {
    return null
  }
  const path = value.length > 1 ? value.replace(/\/+$/, '') : value
  if (
    path === '' ||
    path.startsWith('/') ||
    path.includes(':') ||
    path.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')
  ) {
    return null
  }
  return path
}

/** Owner-set allowed paths, deduped in order, or null when any entry is not a usable
 *  workspace-relative path. An empty result means the owner set no narrower scope. */
export function normalizeObjectiveAllowedPaths(
  values: readonly string[]
): readonly string[] | null {
  if (values.length > 64) {
    return null
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    const path = normalizeObjectiveAllowedPath(value)
    if (path === null) {
      return null
    }
    if (!seen.has(path)) {
      seen.add(path)
      out.push(path)
    }
  }
  return out
}

/** One objective revision a chat's candidates are kept under. Host-set objectives count from 1;
 *  the legacy initial objective candidates recorded before any explicit choice carry is seq 0.
 *  `allowedPaths` is present only when the owner set a narrower scope than the workspace. */
export const PiCandidateObjectiveViewSchema = z
  .object({
    revision: z.string().min(1),
    label: z.string().nullable(),
    seq: z.number().int().nonnegative(),
    at: z.number().int().nonnegative().nullable(),
    allowedPaths: ObjectiveAllowedPathsSchema.optional()
  })
  .strict()
export type PiCandidateObjectiveView = z.infer<typeof PiCandidateObjectiveViewSchema>

/** The host's current objective revision for one chat, and every revision worth browsing: the
 *  legacy initial objective while it is current or still holds candidates, then each explicit
 *  objective the owner set, oldest first. */
export const PiCandidateObjectiveStateSchema = z
  .object({
    current: PiCandidateObjectiveViewSchema,
    objectives: z.array(PiCandidateObjectiveViewSchema)
  })
  .strict()
export type PiCandidateObjectiveState = z.infer<typeof PiCandidateObjectiveStateSchema>

export type PiCandidateObjectiveSetResult =
  | { ok: true; objective: PiCandidateObjectiveView }
  | { ok: false; reason: PiCandidateRefusal }

/** What a client knows of the host's objective capability, from the negotiated capability
 *  list: `supported` (the host serves objective reads; a failed read is unavailable),
 *  `unsupported` (a confirmed older host, where the legacy initial revision applies), or
 *  `unknown` (still probing; treated as unavailable, never as legacy). */
export type PiCandidateObjectiveSupport = 'unknown' | 'supported' | 'unsupported'

export const PiCandidateObjectiveSetResultSchema: z.ZodType<PiCandidateObjectiveSetResult> =
  z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), objective: PiCandidateObjectiveViewSchema }).strict(),
    z.object({ ok: z.literal(false), reason: Refusal }).strict()
  ])

/** Why `reference` may no longer be acted on, or null while it still names the live candidate. */
export function staleCandidateReason(
  reference: PiCandidateReference,
  live: {
    reference: PiCandidateReference
    released: boolean
  } | null
): string | null {
  if (!live || live.reference.candidate !== reference.candidate) {
    return 'the candidate no longer exists'
  }
  if (live.released) {
    return 'the candidate files were let go'
  }
  const now = live.reference
  const same =
    now.sessionId === reference.sessionId &&
    now.workspaceId === reference.workspaceId &&
    now.objectiveRevision === reference.objectiveRevision &&
    now.input === reference.input
  if (!same) {
    return 'the candidate does not match the one that was named'
  }
  return now.epoch === reference.epoch ? null : 'the files were restored since it was named'
}

/**
 * The legacy initial objective revision: the one revision plain Pi chats recorded candidate
 * checkpoints under before the host kept an explicit objective per chat. The host treats it as
 * current only until the owner explicitly sets an objective, and candidates recorded under it
 * stay browsable afterwards. It is never the authority for a chat whose owner has moved on, and
 * it is distinct from any chat observer's own objective identity, which advances on every user
 * message and resets with the process.
 */
export function piCandidateObjectiveRevision(): string {
  return 'pi-objective-v1'
}
