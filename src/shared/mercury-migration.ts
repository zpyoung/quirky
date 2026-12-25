// Moving the Avatar and Bots of one host from Claude to Mercury, and back. The host decides and
// enforces every step; clients only show what it reports. Nothing here carries a credential, a
// display name in diagnostics, a prompt or a path.

import { z } from 'zod'
import type {
  MercuryEngine,
  MercuryProfileBlock,
  MercuryRole,
  MercuryTriggerBlock
} from './mercury-profiles'

/** The host answers `mercuryMigration.*`. A host without it keeps the per-profile controls only. */
export const MERCURY_MIGRATION_CAPABILITY = 'mercury-migration.v1' as const

/** `preview`: only a host whose owner joined the preview may choose Mercury. `default`: the owner
 *  approved Mercury as the default for this release, so every host is offered the migration. */
export const MERCURY_ROLLOUT_STAGE_VALUES = ['preview', 'default'] as const
export type MercuryRolloutStage = (typeof MERCURY_ROLLOUT_STAGE_VALUES)[number]

/** What you decided about moving this host's Avatar and Bots. */
export const MERCURY_MIGRATION_DECISION_VALUES = [
  'undecided',
  'declined',
  'migrated',
  'rolled-back'
] as const
export type MercuryMigrationDecision = (typeof MERCURY_MIGRATION_DECISION_VALUES)[number]

/** Host-wide reasons nothing can move to Mercury. Moving back to Claude never waits on these. */
export const MERCURY_MIGRATION_BLOCK_VALUES = [
  'release-not-qualified',
  'release-not-approved',
  'runtime-not-installed',
  'preview-not-enrolled',
  'journal-unreadable',
  'profiles-unreadable',
  'run-interrupted'
] as const
export type MercuryMigrationBlock = (typeof MERCURY_MIGRATION_BLOCK_VALUES)[number]

export type MercuryMigrationDirection = 'to-mercury' | 'to-claude'

/** Why no call on a profile may spend now, yours included: a limit with no room left until
 *  `retryAt`, or a spending record Quirky can't read. */
export type MercuryMigrationSpendBlock =
  | { reason: 'spend-limit-reached'; retryAt: number }
  | { reason: 'spend-record-unavailable' }

/** Calls that still held spend when a profile left Mercury, as its spending record showed them
 *  then. They stay reserved or uncertain against every limit; leaving releases none of them. */
export type MercuryMigrationUnresolvedSpend = {
  inFlightCalls: number
  uncertainCalls: number
  heldMicros: number
  /** True when any of these calls had no known rates, so `heldMicros` leaves its cost out. */
  unknownCost?: boolean
}

/** Why one supervisor stayed where it was: its profile isn't ready, or nothing on it may spend. */
export type MercuryMigrationSlotBlock =
  | MercuryProfileBlock
  | Exclude<MercuryTriggerBlock, 'unattended-unmetered' | 'unresolved-turn'>

/** One supervisor in a plan: where it runs, and what stops it moving now. */
export type MercuryMigrationSlotPlan = {
  profileKey: string
  role: MercuryRole
  botId: string | null
  /** Shown to you only; diagnostics never carry it. */
  label: string
  engine: MercuryEngine
  /** Null when this profile is ready. */
  block: MercuryProfileBlock | null
  /** Null when its calls may spend; a profile with a spend block doesn't move. */
  spendBlock: MercuryMigrationSpendBlock | null
  /** Whether work you didn't send may spend on it. Moving never waits on this; until it holds,
   *  Mercury runs only the turns you send. */
  unattendedReady: boolean
  conversationsKept: number
}

/** What happened to one supervisor in a run. `busy` and `blocked` left it where it was. */
export const MERCURY_MIGRATION_SLOT_RESULT_VALUES = [
  'pending',
  'moved',
  'unchanged',
  'busy',
  'blocked'
] as const
export type MercuryMigrationSlotResult = (typeof MERCURY_MIGRATION_SLOT_RESULT_VALUES)[number]

export type MercuryMigrationRunSlot = {
  profileKey: string
  role: MercuryRole
  botId: string | null
  from: MercuryEngine
  to: MercuryEngine
  result: MercuryMigrationSlotResult
  block: MercuryMigrationSlotBlock | null
  /** Mercury turns that hadn't settled when the profile left Mercury; they stay in its store and
   *  its next owner reconciles them. Null when they couldn't be read. */
  ambiguous: number | null
  /** The profile's spend still held when it left Mercury, under the profile key above. Null when
   *  the record couldn't be read, or the slot never left Mercury in this run. */
  unresolved: MercuryMigrationUnresolvedSpend | null
  /** Whether Quirky confirmed the profile's owner stopped and its relay closed when it left
   *  Mercury. False means it couldn't, and its spend stays unknown; null when it never left. */
  stopConfirmed: boolean | null
}

export type MercuryMigrationRunPhase = 'running' | 'done' | 'interrupted'

export type MercuryMigrationRun = {
  correlationId: string
  direction: MercuryMigrationDirection
  phase: MercuryMigrationRunPhase
  startedAt: number
  finishedAt: number | null
  slots: MercuryMigrationRunSlot[]
}

export type MercuryMigrationStatus = {
  stage: MercuryRolloutStage
  previewEnrolled: boolean
  decision: MercuryMigrationDecision
  decidedAt: number | null
  /** Whether Quirky should offer you the migration now: you haven't decided and it's open to you. */
  offer: boolean
  /** The engine a new Avatar or Bot profile starts on. */
  defaultEngine: MercuryEngine
  blockers: MercuryMigrationBlock[]
  slots: MercuryMigrationSlotPlan[]
  lastRun: MercuryMigrationRun | null
}

/** A redacted record you can share: no key, fingerprint, name, prompt or path. */
export type MercuryMigrationDiagnostics = {
  kind: 'quirky-mercury-migration-diagnostics'
  version: 1
  generatedAt: number
  quirkyVersion: string
  runtime: {
    pinnedTag: string | null
    installedVersion: string | null
    available: boolean
    /** sha256 of the host's capabilities and the execution policy contract it requires. */
    capabilityDigest: string
  }
  rollout: {
    stage: MercuryRolloutStage
    approvalTag: string | null
    previewEnrolled: boolean
    decision: MercuryMigrationDecision
    defaultEngine: MercuryEngine
  }
  blockers: MercuryMigrationBlock[]
  profiles: {
    profileKey: string
    role: MercuryRole
    engine: MercuryEngine
    block: string | null
    spendBlock: MercuryMigrationSpendBlock['reason'] | null
    unattendedReady: boolean
  }[]
  runs: MercuryMigrationRun[]
  recoverySteps: string[]
}

const ProfileKey = z.string().regex(/^[0-9a-f]{24}$/)

export const MercuryMigrationStatusParams = z.strictObject({})

export const MercuryMigrationSetPreviewParams = z.strictObject({ enrolled: z.boolean() })

/** Names the profiles you reviewed, so a plan that changed since then moves nothing unexpected. */
export const MercuryMigrationMigrateParams = z.strictObject({
  reviewed: z.array(ProfileKey).max(256)
})

export const MercuryMigrationDeclineParams = z.strictObject({})

/** `stopRunning` stops a Mercury turn that is still running; it stays recoverable in its store. */
export const MercuryMigrationRollbackParams = z.strictObject({ stopRunning: z.boolean() })

export const MercuryMigrationDiagnosticsParams = z.strictObject({})

export function mercuryMigrationBlockText(reason: MercuryMigrationBlock): string {
  switch (reason) {
    case 'release-not-qualified':
      return 'No signed Mercury release this Quirky can run is available yet.'
    case 'release-not-approved':
      return "This Mercury release hasn't been approved for Avatar and Bots yet."
    case 'runtime-not-installed':
      return 'Install Mercury on this host first.'
    case 'preview-not-enrolled':
      return 'Join the Mercury preview on this host to move to Mercury.'
    case 'journal-unreadable':
      return "Quirky couldn't read this host's migration record. Moving back to Claude still works."
    case 'profiles-unreadable':
      return "Quirky couldn't read this host's Mercury profiles. Move back to Claude to recover."
    case 'run-interrupted':
      return 'The last migration stopped partway. Continue it or move back to Claude.'
  }
}

/** What you can do about each blocker, for diagnostics and the Settings panel alike. */
export function mercuryMigrationRecoveryStep(reason: MercuryMigrationBlock): string {
  switch (reason) {
    case 'release-not-qualified':
      return 'Update Quirky once a signed Mercury release is qualified for it.'
    case 'release-not-approved':
      return 'Keep using Claude, or join the preview once the release is approved for it.'
    case 'runtime-not-installed':
      return 'Install or repair Mercury in Settings > Avatar.'
    case 'preview-not-enrolled':
      return 'Turn on "Try Mercury (preview)" in Settings > Avatar.'
    case 'journal-unreadable':
      return 'Move back to Claude; Quirky keeps the unreadable record beside the new one.'
    case 'profiles-unreadable':
      return 'Move back to Claude; Quirky keeps the unreadable profiles and every Mercury store.'
    case 'run-interrupted':
      return 'Open Settings > Avatar and choose Continue migration or Move back to Claude.'
  }
}
