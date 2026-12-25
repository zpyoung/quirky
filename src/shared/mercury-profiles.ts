// The Mercury identity each Avatar and Bot can run on, as the host that runs them reports it. No
// field here ever carries a credential, a route token or a prompt: a profile names its key only by
// whether one is stored and a short fingerprint of it.

import { z } from 'zod'
import type { MercuryConnectionSettings } from './mercury-connections'

/** The host answers `mercuryProfiles.*`. Clients show engine and profile controls only where the
 *  host lists this, so an older host keeps its Claude-only settings untouched. */
export const MERCURY_PROFILES_CAPABILITY = 'mercury-profiles.v1' as const

/** The structured agent Avatar and Bot chats run on when their engine is Mercury. It is never
 *  offered as a general chat agent: only the Avatar and Bot launch bindings start it. */
export const MERCURY_SUPERVISOR_AGENT = 'mercury-supervisor' as const

export const MERCURY_ENGINE_VALUES = ['claude', 'mercury'] as const
export type MercuryEngine = (typeof MERCURY_ENGINE_VALUES)[number]

export const MERCURY_ROLE_VALUES = ['avatar', 'bot'] as const
export type MercuryRole = (typeof MERCURY_ROLE_VALUES)[number]

/** Models a Mercury profile may call. The relay refuses any request naming another. */
export const MERCURY_MODEL_VALUES = [
  'claude-sonnet-5-5',
  'claude-opus-5-5',
  'claude-haiku-5-5'
] as const
export type MercuryModel = (typeof MERCURY_MODEL_VALUES)[number]
export const MERCURY_DEFAULT_MODEL: MercuryModel = 'claude-sonnet-5-5'

/** Raised whenever the consent wording changes, so an older acceptance stops counting. */
export const MERCURY_API_CONSENT_REVISION = 1

/** Why a profile can't take a turn. Every value stops new turns; none is ever bypassed. */
export const MERCURY_PROFILE_BLOCK_VALUES = [
  'resetting',
  'runtime-unavailable',
  'secret-protection-unavailable',
  'credential-missing',
  'connection-required',
  'provider-update',
  'rates-required',
  'credential-rejected',
  'consent-required',
  'paused',
  'archived',
  'profile-mismatch',
  'rate-limited',
  'credit-exhausted',
  'soul-conflict'
] as const
export type MercuryProfileBlock = (typeof MERCURY_PROFILE_BLOCK_VALUES)[number]

/** Why one turn was refused while the profile itself is ready. Unattended work stays refused
 *  until spending is metered against a limit you set, and so does work for a chat whose last turn
 *  has an outcome Mercury lost, until your next message there. A spending limit with no room left, or a
 *  spending record Quirky can't read, refuses every turn, yours included. */
export const MERCURY_TRIGGER_BLOCK_VALUES = [
  'unattended-unmetered',
  'unresolved-turn',
  'spend-limit-reached',
  'spend-record-unavailable'
] as const
export type MercuryTriggerBlock = (typeof MERCURY_TRIGGER_BLOCK_VALUES)[number]

export type MercuryProfileReadiness =
  | { state: 'ready' }
  | { state: 'blocked'; reason: MercuryProfileBlock; retryAt?: number | null }

/** What the provider said last about this profile's key, kept until the key or the time moves on. */
export type MercuryProviderFault = {
  kind: 'credential-rejected' | 'rate-limited' | 'credit-exhausted'
  at: number
  retryAt: number | null
}

export type MercuryProfileStatus = {
  /** Digest of host, Quirky profile, role, bot and store generation; never a display name. */
  profileKey: string
  role: MercuryRole
  botId: string | null
  engine: MercuryEngine
  model: MercuryModel
  connection?: MercuryConnectionSettings
  storeGeneration: number
  paused: boolean
  archivedAt: number | null
  consent: { acceptedAt: number; revision: number } | null
  credential: { present: boolean; fingerprint: string | null; updatedAt: number | null }
  readiness: MercuryProfileReadiness
  providerFault: MercuryProviderFault | null
  /** Bots only: the SOUL.md revision Mercury last ran, and whether its copy differs and waits. */
  soul: { appliedHash: string | null; conflict: boolean } | null
}

export type MercuryRuntimeAvailability = { available: true } | { available: false; reason: string }

export type MercuryProfilesListResult = {
  runtime: MercuryRuntimeAvailability
  consentRevision: number
  profiles: MercuryProfileStatus[]
}

/** What switching a profile to Mercury carries over and what it leaves where it is. */
export type MercuryMigrationPreview = {
  profileKey: string
  carried: { definition: boolean; soul: boolean; model: MercuryModel }
  /** Claude conversations stay readable in Quirky and are never copied into Mercury. */
  conversationsKept: number
  notImported: readonly ('credentials' | 'private-memory' | 'tool-grants')[]
}

export type MercuryResetPreview = {
  profileKey: string
  storeGeneration: number
  nextGeneration: number
  /** Turns on the current store that haven't settled; a reset waits until there are none. Null
   *  when Quirky couldn't read them, which also blocks a reset. */
  unsettled: number | null
}

const NonEmpty = z.string().trim().min(1).max(128)

export const MercuryProfileTarget = z.discriminatedUnion('role', [
  z.strictObject({ role: z.literal('avatar') }),
  z.strictObject({ role: z.literal('bot'), botId: NonEmpty })
])
export type MercuryProfileTarget = z.infer<typeof MercuryProfileTarget>

export const MercuryProfilesListParams = z.strictObject({})

export const MercuryProfilesSetEngineParams = z.strictObject({
  target: MercuryProfileTarget,
  engine: z.enum(MERCURY_ENGINE_VALUES)
})

export const MercuryProfilesSetModelParams = z.strictObject({
  target: MercuryProfileTarget,
  model: z.enum(MERCURY_MODEL_VALUES)
})

/** Anthropic keys start with `sk-ant-`; the bound keeps a paste of something else out. */
export const MercuryProfilesSetCredentialParams = z.strictObject({
  target: MercuryProfileTarget,
  apiKey: z
    .string()
    .trim()
    .regex(/^sk-ant-[A-Za-z0-9_-]{16,256}$/)
})

export const MercuryProfilesTargetParams = z.strictObject({ target: MercuryProfileTarget })

export const MercuryProfilesConsentParams = z.strictObject({
  target: MercuryProfileTarget,
  revision: z.number().int().min(1),
  accepted: z.boolean()
})

export const MercuryProfilesSetPausedParams = z.strictObject({
  target: MercuryProfileTarget,
  paused: z.boolean()
})

export const MercuryProfilesSetArchivedParams = z.strictObject({
  target: MercuryProfileTarget,
  archived: z.boolean()
})

/** Names the generation the person reviewed, so a reset someone else already ran isn't repeated. */
export const MercuryProfilesResetParams = z.strictObject({
  target: MercuryProfileTarget,
  fromGeneration: z.number().int().min(0)
})

export const MercuryProfilesSoulResolveParams = z.strictObject({
  botId: NonEmpty,
  /** The Mercury copy's hash the person reviewed. */
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  choice: z.enum(['keep-quirky', 'review-mercury'])
})

export type MercurySoulReview = {
  botId: string
  hash: string
  confirmed: string
  mercury: string
}

export function mercuryBlockText(reason: MercuryProfileBlock | MercuryTriggerBlock): string {
  switch (reason) {
    case 'resetting':
      return 'This profile is being reset; nothing starts until it finishes.'
    case 'runtime-unavailable':
      return "Mercury isn't installed and ready on this host."
    case 'secret-protection-unavailable':
      return 'Quirky needs Keychain protection before it can hold an API key.'
    case 'credential-missing':
      return 'Add an Anthropic API key for this profile.'
    case 'connection-required':
      return 'Reconnect the selected provider in Avatar settings.'
    case 'provider-update':
      return 'Update Mercury on this host to use this connection.'
    case 'rates-required':
      return 'Enter token rates for this model to enforce the spending limit.'
    case 'credential-rejected':
      return 'The provider rejected this connection. Reconnect, then retry your message.'
    case 'consent-required':
      return 'Confirm that Mercury may make API calls billed to your Anthropic account.'
    case 'paused':
      return 'This profile is paused.'
    case 'archived':
      return 'This profile is archived.'
    case 'profile-mismatch':
      return "This chat belongs to another Mercury profile, so it won't run here."
    case 'rate-limited':
      return 'The provider is rate limiting this connection. Wait before trying again.'
    case 'credit-exhausted':
      return 'This account has run out of credit or reached its quota.'
    case 'soul-conflict':
      return "Mercury's copy of SOUL.md changed. Review it before the bot runs again."
    case 'unattended-unmetered':
      return 'Mercury runs only turns you send yourself until spending limits are available.'
    case 'unresolved-turn':
      return "Mercury can't tell whether the last turn in this chat finished. Check its effects, then send the chat a message."
    case 'spend-limit-reached':
      return 'This profile reached a spending limit you set. It runs again when that period resets or you raise the limit.'
    case 'spend-record-unavailable':
      return "Quirky can't read its spending record, so Mercury sends no calls."
  }
}
