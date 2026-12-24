import type { CheckExpectation, CheckInput } from './check-results.js'

export const OWNERSHIP_VERSION: 1
export const OWNERSHIP_CHANGE_LIMIT: 256
export const OWNERSHIP_PATH_LIMIT: 10_000

export type OwnershipMember = CheckExpectation['member']

export type OwnershipOperation = { plugin: string; operation: string; version: number }

/** A second implementation a named person accepted for these files and this mechanism revision. */
export type OwnershipException = {
  id: string
  paths: string[]
  rationale: string
  approvedBy: string
  sourceRevision: string
  mechanismRevision: number
}

/** The one existing implementation of a behavior. It names no assignee and grants no merge right. */
export type OwnershipMechanism = {
  /** Stable across renames, reconnects and later map revisions. */
  id: string
  domain: string
  revision: number
  behavior: string
  aliases: string[]
  authority: {
    /** `digest` is the SHA-256 of the whole file when a person last reviewed the mapping. */
    modules: { path: string; declares: string[]; digest: string }[]
    provider: { plugin: string; version: number; operations: string[] } | null
  }
  readers: { domain: string; paths: string[] }[]
  constraints: string[]
  reviewRule: { id: string; text: string }
  exceptions: OwnershipException[]
}

export type OwnershipMap = {
  version: 1
  id: string
  revision: number
  sourceRevision: string
  scope: { project: string; member: OwnershipMember }
  mechanisms: OwnershipMechanism[]
}

/** The caller's access as the owning host sees it now. */
export type OwnershipGrant = {
  id: string
  revision: string
  project: string
  members: OwnershipMember[]
}

/** File digests the owning host read at `input`. `null` is a missing file. */
export type OwnershipSnapshot = {
  input: CheckInput
  files: Record<string, string | null>
}

export type OwnershipChange = {
  id: string
  /** A mechanism ID or alias. `null` when nothing was declared, as for an unplanned part of a diff. */
  behavior: string | null
  /** Exact repository paths. List both sides of a rename. */
  paths: string[]
  contracts: OwnershipOperation[]
  newMechanism: { rationale: string } | null
}

export type OwnershipQuery = {
  version: 1
  project: string
  member: OwnershipMember
  input: CheckInput
  changes: OwnershipChange[]
}

export type OwnershipRelation = 'writer' | 'consumer' | 'competing' | 'sanctioned' | 'unverified'

export type OwnershipMatch = {
  mechanism: string
  relation: OwnershipRelation
  via: ('behavior' | 'path' | 'contract')[]
  /** `unlisted_paths`: it names the behavior and has files that neither the map nor an exception lists. */
  reasons: (
    | 'mapping_stale'
    | 'contract_version_changed'
    | 'behavior_ambiguous'
    | 'paths_unknown'
    | 'unlisted_paths'
  )[]
  exception: { id: string; state: 'current' | 'outdated' } | null
}

export type OwnershipChangeAnswer = {
  id: string
  status: 'mapped' | 'stale' | 'ambiguous' | 'unmapped' | 'new'
  matches: OwnershipMatch[]
}

export type OwnershipFreshness = {
  state: 'current' | 'stale'
  reasons: { code: 'evidence_missing' | 'evidence_changed' | 'evidence_unobserved'; path: string }[]
}

export type OwnershipAnswer =
  /** The same for a missing grant, another project and an unlisted member. */
  | { version: 1; status: 'denied' }
  | {
      version: 1
      status: 'unavailable'
      reason:
        | 'unsupported_version'
        | 'malformed_query'
        | 'map_unavailable'
        | 'snapshot_unavailable'
        | 'input_changed'
    }
  | {
      version: 1
      status: 'answered'
      /** What a recorded review was about. It covers nothing once any part differs. */
      basis: {
        map: { id: string; revision: number; sourceRevision: string }
        project: string
        member: OwnershipMember
        input: CheckInput
        grant: { id: string; revision: string }
      }
      changes: OwnershipChangeAnswer[]
      mechanisms: (OwnershipMechanism & { freshness: OwnershipFreshness })[]
    }

export const QUIRKY_OWNERSHIP_MAP: OwnershipMap

export function ownershipEvidencePaths(map: OwnershipMap): string[]

/** Reads only its arguments and validates all four. `map: null` turns the lookup off. */
export function lookupOwnership(
  query: unknown,
  context: { map: unknown; grant: unknown; snapshot: unknown }
): OwnershipAnswer
