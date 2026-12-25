import type { FileReferenceInspection } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { isFile } from './file-reference-state'
import type { ResourceEntry } from './resource-entry'

/** `unknown` and `offline` say that nobody could tell, never that the source is gone. */
export const healthStateSchema = z.enum([
  'current',
  'changed',
  'missing',
  'ambiguous',
  'inaccessible',
  'superseded',
  'unknown',
  'offline'
])
export type HealthState = z.infer<typeof healthStateSchema>

export const healthReasonSchema = z.enum([
  'lines',
  'lines_gone',
  'edited',
  'branch',
  'rewritten',
  'replaced',
  /** It was renamed, and this resource already points to its new place. */
  'followed',
  /** It was renamed, and another saved resource already points to its new place. */
  'moved',
  'outside',
  'workspace',
  'remote',
  'too_large',
  'secret',
  'unsupported',
  'provider_off',
  'no_answer',
  /** Its provider failed a moment ago or is busy, so it wasn't asked. */
  'not_asked',
  /** Nothing here can check this kind of source without fetching it. */
  'not_checkable'
])
export type HealthReason = z.infer<typeof healthReasonSchema>

export const successorSchema = z.strictObject({ id: z.string().min(1), name: z.string().min(1) })

export const healthSchema = z.strictObject({
  state: healthStateSchema,
  reason: healthReasonSchema.nullable(),
  /** `revision` compared what it says, `presence` only found it there. */
  coverage: z.enum(['revision', 'presence', 'none']),
  observedRevision: z.string().min(1).nullable(),
  /** The record that replaced a superseded one. */
  successor: successorSchema.nullable(),
  /** Null when it was never checked. */
  checkedAt: z.int().nonnegative().nullable()
})
export type Health = z.infer<typeof healthSchema>

export const healthOf = (
  state: HealthState,
  reason: HealthReason | null = null,
  more: Partial<Health> = {}
): Health => ({
  state,
  reason,
  coverage: 'none',
  observedRevision: null,
  successor: null,
  checkedAt: null,
  ...more
})

/** What can be said without asking anyone. */
export function assumedHealth({ source }: Pick<ResourceEntry, 'source'>): Health {
  if (source.kind === 'snippet') {
    // The text itself is saved, so there is no other copy to compare it with.
    return healthOf('current', null, { coverage: 'revision' })
  }
  return isFile(source) || source.kind === 'record'
    ? healthOf('unknown', 'not_asked')
    : healthOf('unknown', 'not_checkable')
}

/** False when nobody could tell how the source is now. */
export const isAnswered = ({ state }: Health): boolean => state !== 'unknown' && state !== 'offline'

/**
 * Which checkout to open is a question for the desktop. To a reader it is simply there. The reason
 * only tells what can never be checked from what may answer later.
 */
export const healthForReader = ({
  state,
  reason,
  checkedAt
}: Pick<Health, 'state' | 'reason' | 'checkedAt'>) => ({
  state: state === 'ambiguous' ? ('current' as const) : state,
  reason: state === 'unknown' || state === 'inaccessible' ? reason : null,
  checkedAt
})

/** `compared` tells whether the host had an earlier revision to compare with. */
export function fileHealth(result: FileReferenceInspection, compared: boolean): Health {
  const observedRevision = result.lines?.digest ?? result.revision ?? null
  const seen = {
    coverage: compared && observedRevision !== null ? 'revision' : 'presence',
    observedRevision
  } as const
  const { state, reason } = result
  switch (state) {
    case 'available':
      return healthOf('current', null, seen)
    case 'ambiguous':
      return healthOf('ambiguous', null, { coverage: 'presence' })
    case 'offline':
      return healthOf('offline')
    case 'missing':
      return healthOf('missing', reason === 'workspace' || reason === 'branch' ? reason : null)
    case 'unsupported':
      return reason === 'remote'
        ? healthOf('inaccessible', 'remote')
        : healthOf(
            'unknown',
            reason === 'too_large' || reason === 'secret' ? reason : 'unsupported'
          )
    case 'changed':
      switch (reason) {
        case 'outside':
          return healthOf('inaccessible', 'outside')
        case 'lines':
          return healthOf('changed', result.lines ? 'lines' : 'lines_gone', seen)
        case 'edited':
        case 'branch':
        case 'rewritten':
          return healthOf('changed', reason, seen)
        default:
          return healthOf('changed', 'replaced', seen)
      }
  }
}
