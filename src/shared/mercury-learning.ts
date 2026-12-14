// What the host that runs Avatar and Bots reports about a Mercury profile's native memory and
// reviewed skills. Everything here comes from the profile's own Mercury owner: Quirky keeps no
// copy of a note or a skill. Note and skill text is what a model wrote, so clients show it as
// plain text and never act on it.

import { z } from 'zod'
import { MercuryProfileTarget } from './mercury-profiles'

/** The host answers `mercuryLearning.*`. Clients show memory and skill controls only where the
 *  host lists this, so an older host shows none and nothing reads as supported by accident. */
export const MERCURY_LEARNING_CAPABILITY = 'mercury-learning.v1' as const

/** The host also lets a paired phone correct a note, read a skill's history, restore it and share
 *  it into another profile for a fresh review there. Export never reaches a phone, so a host that
 *  lists only `mercury-learning.v1` shows its phone none of these. */
export const MERCURY_LEARNING_PHONE_CAPABILITY = 'mercury-learning-phone.v1' as const

export const MERCURY_LEARNING_FEATURE_VALUES = [
  'notes',
  'note-writes',
  'embedding',
  'background-processing',
  'skill-review',
  'skill-drafts',
  'skill-use',
  'slash-learn',
  'skill-history',
  'skill-transfer'
] as const
export type MercuryLearningFeature = (typeof MERCURY_LEARNING_FEATURE_VALUES)[number]

/** Why a feature can't be used. None of these falls back to anything else. */
export const MERCURY_LEARNING_UNAVAILABLE_VALUES = [
  'gateway-unsupported',
  'managed-build',
  'owner-unavailable',
  'unmetered',
  'not-opted-in'
] as const
export type MercuryLearningUnavailable = (typeof MERCURY_LEARNING_UNAVAILABLE_VALUES)[number]

export type MercuryLearningFeatureState =
  | { available: true }
  | { available: false; reason: MercuryLearningUnavailable }

/** What you let this profile's chats do on their own; each is off until you turn it on. */
export type MercuryLearningOptIns = { noteWrites: boolean; skillDrafts: boolean; skillUse: boolean }

export const MERCURY_LEARNING_OPT_IN_VALUES = ['noteWrites', 'skillDrafts', 'skillUse'] as const
export type MercuryLearningOptIn = (typeof MERCURY_LEARNING_OPT_IN_VALUES)[number]

export type MercuryLearningStatus = {
  profileKey: string
  optIns: MercuryLearningOptIns
  /** Whether the owner injects its notes into this profile's own chats; a profile-level switch. */
  recall: { memory: boolean; user: boolean } | null
  /** Opt-ins reach a chat only on owners that bind sessions to Quirky's grant. */
  grantsApply: boolean
  features: Record<MercuryLearningFeature, MercuryLearningFeatureState>
  /** The owner's own projects, whose notes reach only chats bound to that project. */
  projects: { id: string; name: string }[]
}

export const MERCURY_NOTE_TARGET_VALUES = ['memory', 'user', 'project'] as const
export type MercuryNoteTarget = (typeof MERCURY_NOTE_TARGET_VALUES)[number]

export const MERCURY_NOTE_ORIGIN_VALUES = ['agent', 'host', 'unknown'] as const
export type MercuryNoteOrigin = (typeof MERCURY_NOTE_ORIGIN_VALUES)[number]

export type MercuryMemoryNote = {
  /** `sha256:` of the note's text, so a corrected note has a new id. */
  id: string
  text: string
  origin: MercuryNoteOrigin
  sessionId: string | null
  recordedAt: number | null
}

/** One notes file. Its revision moves on every write, by a model or by you. */
export type MercuryNoteScope = {
  target: MercuryNoteTarget
  projectId: string | null
  revision: number
  entries: MercuryMemoryNote[]
}

/** Copies forgetting doesn't reach, as the owner names them. */
export const MERCURY_RETAINED_VALUES = [
  'session_transcripts',
  'session_exports',
  'session_search_index',
  'native_profile_backups'
] as const

export type MercuryForgetResult = {
  revision: number
  backupsRemoved: number
  retained: string[]
}

export type MercuryNoteExport = { format: 'mercury-notes-v1'; scopes: MercuryNoteScope[] }

export const MERCURY_SKILL_REVIEW_STATUS_VALUES = ['pending', 'approved', 'rejected'] as const
export type MercurySkillReviewStatus = (typeof MERCURY_SKILL_REVIEW_STATUS_VALUES)[number]
export const MERCURY_SKILL_REVIEW_ORIGIN_VALUES = [
  'agent_authored',
  'user_taught',
  'refined',
  'consolidation',
  'imported',
  'operator',
  'settled',
  'unknown'
] as const
export type MercurySkillReviewOrigin = (typeof MERCURY_SKILL_REVIEW_ORIGIN_VALUES)[number]

export type MercurySkillReviewSummary = {
  id: string
  revision: string
  status: MercurySkillReviewStatus
  skills: string[]
  /** The skill moved since this review was proposed; approving it is refused. */
  stale: boolean
  /** How the proposal came about, as Mercury recorded it; an owner that doesn't say is `unknown`. */
  origin: MercurySkillReviewOrigin
  /** The chat it was proposed in, when it came from one. */
  sessionId: string | null
}

export type MercurySkillFileChange = {
  path: string
  before: string | null
  after: string | null
  /** Not plain text: it never runs from a review and can't be shared. */
  executable: boolean
}

export type MercurySkillReview = MercurySkillReviewSummary & {
  changes: {
    name: string
    baseRevision: number | null
    currentRevision: number | null
    archived: boolean
    beforeArchived: boolean | null
    files: MercurySkillFileChange[]
    /** Tool access SKILL.md asks for. Approving grants none of it. */
    requestedTools: string[]
  }[]
  /** Set when Quirky shared this skill in from another profile. */
  sharedFrom: MercurySkillShareRecord | null
}

export type MercurySkillRevision = {
  revision: number
  precedingRevision: number | null
  action: string
  origin: string
  changedAt: number | null
  reviewId: string | null
}

export type MercurySkillHistory = {
  name: string
  current: number
  origin: string
  revisions: MercurySkillRevision[]
}

export type MercurySkillShareRecord = {
  at: number
  sourceProfileKey: string
  destinationProfileKey: string
  name: string
  sourceRevision: number
  digest: string
  reviewId: string
}

const Id = z.string().trim().min(1).max(256)
const SkillName = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/)
/** Skill file paths stay inside the skill: relative, no `..`, no hidden folders. */
const SkillPath = z
  .string()
  .min(1)
  .max(256)
  .regex(/^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._/-]+$/)
const Revision = z.number().int().min(0)

const NoteScope = z.discriminatedUnion('target', [
  z.strictObject({ target: z.literal('memory') }),
  z.strictObject({ target: z.literal('user') }),
  z.strictObject({ target: z.literal('project'), projectId: Id })
])
export type MercuryNoteScopeRef = z.infer<typeof NoteScope>

export const MercuryLearningTargetParams = z.strictObject({ target: MercuryProfileTarget })

export const MercuryLearningSetRecallParams = z.strictObject({
  target: MercuryProfileTarget,
  enabled: z.boolean()
})

export const MercuryLearningSetOptInParams = z.strictObject({
  target: MercuryProfileTarget,
  optIn: z.enum(MERCURY_LEARNING_OPT_IN_VALUES),
  enabled: z.boolean()
})

export const MercuryNotesListParams = z.strictObject({
  target: MercuryProfileTarget,
  scope: NoteScope
})

export const MercuryNoteAddParams = z.strictObject({
  target: MercuryProfileTarget,
  scope: NoteScope,
  text: z.string().trim().min(1).max(4_096)
})

export const MercuryNoteCorrectParams = z.strictObject({
  target: MercuryProfileTarget,
  scope: NoteScope,
  entryId: Id,
  expectedRevision: Revision,
  text: z.string().trim().min(1).max(4_096)
})

export const MercuryNoteForgetParams = z.strictObject({
  target: MercuryProfileTarget,
  scope: NoteScope,
  entryId: Id,
  expectedRevision: Revision
})

export const MercurySkillReviewParams = z.strictObject({
  target: MercuryProfileTarget,
  proposalId: Id
})

export const MercurySkillDecideParams = z.strictObject({
  target: MercuryProfileTarget,
  proposalId: Id,
  expectedRevision: z.string().trim().min(1).max(256),
  approve: z.boolean()
})

export const MercurySkillFileEdit = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('put'), path: SkillPath, content: z.string().max(65_536) }),
  z.strictObject({ action: z.literal('remove'), path: SkillPath })
])
export type MercurySkillFileEdit = z.infer<typeof MercurySkillFileEdit>

/** Your edit to a pending review, proposed as its replacement against the skill's revision. */
export const MercurySkillEditParams = z.strictObject({
  target: MercuryProfileTarget,
  proposalId: Id,
  files: z.array(MercurySkillFileEdit).min(1).max(32)
})

export const MercurySkillHistoryParams = z.strictObject({
  target: MercuryProfileTarget,
  name: SkillName
})

export const MercurySkillRestoreParams = z.strictObject({
  target: MercuryProfileTarget,
  name: SkillName,
  revision: z.number().int().min(1)
})

export const MercurySkillShareParams = z.strictObject({
  source: MercuryProfileTarget,
  destination: MercuryProfileTarget,
  name: SkillName,
  /** The approved revision you reviewed; a skill that moved since is refused as stale. */
  revision: z.number().int().min(1)
})

export function mercuryLearningUnavailableText(reason: MercuryLearningUnavailable): string {
  switch (reason) {
    case 'gateway-unsupported':
      return "This Mercury version doesn't offer it."
    case 'managed-build':
      return "Quirky's Mercury build leaves it out."
    case 'owner-unavailable':
      return "Mercury isn't running for this profile, so Quirky couldn't ask it."
    case 'unmetered':
      return 'It spends money without a turn you sent, so it stays off until spending is metered.'
    case 'not-opted-in':
      return 'Off until you turn it on.'
  }
}
