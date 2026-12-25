import { asSavedData, type HandoffResourceRef } from '@quirky/plugin-sdk/handoff'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { RefusalCode } from './reference-refusal'

/** As a worker gets it, so an answer and a stage brief both have room for more than the copy. */
export const MAX_COPY_CHARACTERS = 24_000
export const MAX_COPY_BYTES = 40_000

const count = z.int().nonnegative()
export const digest = z.string().regex(/^[a-f0-9]{64}$/)

export const COPIED_KINDS = [
  'project-path',
  'workspace-path',
  'snippet',
  'chat',
  'artifact',
  'record'
] as const

/** Where a copy came from. It holds nothing that opens the source, and no verdict on it. */
export const frozenSourceSchema = z.strictObject({
  version: z.literal(1),
  kind: z.enum(COPIED_KINDS),
  identity: z.string().min(1),
  name: z.string().min(1),
  hostId: z.string().min(1),
  /** Desktop callers only, because a worktree ID holds its absolute path. */
  workspace: z.string().min(1).nullable(),
  headCommit: z.string().min(1).nullable(),
  /** Whether it differed from the last commit. Null when nobody could tell. */
  uncommitted: z.boolean().nullable(),
  /** Covers every copied file with its path. Desktop callers only, like every plain digest. */
  manifestDigest: digest.nullable(),
  lines: z.strictObject({ start: z.int().positive(), end: z.int().positive() }).nullable(),
  record: z
    .strictObject({
      pluginKey: z.string().min(1),
      type: z.string().min(1),
      id: z.string().min(1),
      revision: z.string().min(1)
    })
    .nullable(),
  /** `omitted` counts what a folder was copied without, by reason. */
  coverage: z
    .strictObject({ files: count, bytes: count, omitted: z.record(z.string(), count) })
    .nullable(),
  /** How much of what the user picked was kept with the resource. Null when its source was read. */
  keptText: z.enum(['whole', 'start', 'unknown']).nullable()
})
export type FrozenSource = z.infer<typeof frozenSourceSchema>

/** `revisionOf` names the source without a digest, because a plain one would confirm guesses. */
export type CapturedText = { source: FrozenSource; revisionOf: string; text: string }
export type CopiedText = CapturedText & { label: string }

export type FrozenInputState = 'kept' | 'expired' | 'deleted' | 'withdrawn'
export type FrozenInput = {
  id: string
  resourceId: string
  /** Whether the resource it was copied from is still saved. */
  hasResource: boolean
  bindingRevision: number
  label: string
  source: FrozenSource
  revision: string
  /** Salted, so whoever reads it can't check a guess at a short secret. */
  digest: string
  /** Of the text alone. Desktop callers only. */
  contentDigest: string
  characters: number
  state: FrozenInputState
  capturedAt: number
  expiresAt: number
}
export type FrozenInputRef = Pick<HandoffResourceRef, 'id' | 'revision' | 'digest'>

export type FrozenInputUse = {
  consumer: string
  kind: 'loop' | 'pipeline-run'
  placeId: string
  name: string
}

/** Tells a worker when a copy leaves something out, or when nobody noted whether it does. */
export function completenessOf({ coverage, keptText }: FrozenSource): 'partial' | 'unknown' | null {
  const omitted = Object.values(coverage?.omitted ?? {}).some((left) => left > 0)
  return omitted || keptText === 'start' ? 'partial' : keptText === 'unknown' ? 'unknown' : null
}

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
export const saltedDigest = (salt: string, text: string) => sha256(`${salt}\0${text}`)

export const charactersOf = (text: string) => asSavedData(text).length

/** Why this text can't be copied exactly, or null when it can. */
export function textProblem(text: string): RefusalCode | null {
  // A lone surrogate can't be encoded, and a control character can rewrite what a terminal shows.
  if (/\p{Cs}|[^\P{Cc}\t\n\r]/u.test(text)) {
    return 'copy_unreadable'
  }
  const delivered = asSavedData(text)
  return delivered.length > MAX_COPY_CHARACTERS ||
    Buffer.byteLength(JSON.stringify(delivered)) > MAX_COPY_BYTES
    ? 'copy_too_large'
    : null
}
