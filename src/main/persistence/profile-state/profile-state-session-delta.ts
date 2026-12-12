import {
  profileStateDocumentChunks,
  splitProfileStateDocument,
  type ProfileStateDocumentPart
} from './profile-state-document-parts'
import { hashProfileStatePayload, isRecord } from './profile-state-document-validation'

export type ProfileStateSessionDelta = {
  domain: string
  baseHash: string
  resultHash: string
  order: readonly string[]
  changed: readonly (readonly [key: string, payload: string])[]
}

export type ProfileStateSessionBaseline = {
  hash: string
  parts: ReadonlyMap<string, string>
}

const MINIMUM_DELTA_CANDIDATE_LENGTH = 1_024

function isSessionDomain(
  domain: unknown
): domain is 'workspaceSession' | 'workspaceSessionsByHostId' {
  switch (domain) {
    case 'workspaceSession':
    case 'workspaceSessionsByHostId':
      return true
    default:
      return false
  }
}

export function prepareProfileStateSessionDelta(
  domain: string,
  payload: string | null,
  previous: ProfileStateSessionBaseline | undefined
): { baseline: ProfileStateSessionBaseline; delta?: ProfileStateSessionDelta } | undefined {
  if (
    !isSessionDomain(domain) ||
    payload === null ||
    payload.length < MINIMUM_DELTA_CANDIDATE_LENGTH
  ) {
    return undefined
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    // The writer owns payload validation; it must reject this replacement, not skip it.
    return undefined
  }
  const parts = splitProfileStateDocument(domain, payload, parsed)
  if (!parts) {
    return undefined
  }
  const baseline = { hash: hashProfileStatePayload(payload), parts: new Map<string, string>() }
  const changed: [string, string][] = []
  let wireLength = 256
  for (const part of parts) {
    const hash = hashProfileStatePayload(part.payload)
    baseline.parts.set(part.key, hash)
    if (previous) {
      wireLength += part.key.length * 2 + 4
      if (hash !== previous.parts.get(part.key)) {
        wireLength += part.key.length * 2 + part.payload.length + 8
        changed.push([part.key, part.payload])
      }
    }
  }
  if (!previous || wireLength >= payload.length) {
    return { baseline }
  }
  return {
    baseline,
    delta: {
      domain,
      baseHash: previous.hash,
      resultHash: baseline.hash,
      order: [...baseline.parts.keys()],
      changed
    }
  }
}

export function isProfileStateSessionDelta(value: unknown): value is ProfileStateSessionDelta {
  return (
    isRecord(value) &&
    isSessionDomain(value.domain) &&
    typeof value.baseHash === 'string' &&
    typeof value.resultHash === 'string' &&
    Array.isArray(value.order) &&
    value.order.every((key) => typeof key === 'string') &&
    Array.isArray(value.changed) &&
    value.changed.every(
      (entry) =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === 'string' &&
        typeof entry[1] === 'string'
    )
  )
}

export function applyProfileStateSessionDelta(
  delta: ProfileStateSessionDelta,
  previous: ReadonlyMap<string, ProfileStateDocumentPart>
): string {
  const changed = new Map(delta.changed)
  const parts: ProfileStateDocumentPart[] = []
  const seen = new Set<string>()
  for (const key of delta.order) {
    const old = previous.get(key)
    const next = changed.get(key)
    const path: unknown = old?.path ?? JSON.parse(key)
    if (
      seen.has(key) ||
      (next === undefined && old === undefined) ||
      !Array.isArray(path) ||
      path.length === 0 ||
      !path.every((item): item is string => typeof item === 'string')
    ) {
      throw new Error(`Profile state session delta has an invalid entry: ${delta.domain}`)
    }
    seen.add(key)
    if (next !== undefined) {
      changed.delete(key)
      parts.push({ key, path, payload: next })
    } else if (old) {
      parts.push(old)
    }
  }
  const payload = Array.from(profileStateDocumentChunks(parts)).join('')
  if (changed.size !== 0 || hashProfileStatePayload(payload) !== delta.resultHash) {
    throw new Error(`Profile state session delta does not match its target: ${delta.domain}`)
  }
  return payload
}
