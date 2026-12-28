import { createHash } from 'node:crypto'
import { redactDiagnostic } from './usage-cost-rollup'
import type { LegacyRun } from './legacy-history-schema'

/**
 * Sanitization for imported legacy data. Legacy exports are untrusted input:
 * the delta writer already kept only gate codes and counters, but a forged part
 * file can contain arbitrary text. Every stored/displayed string therefore
 * passes through here: secrets via the existing diagnostic redactor, absolute
 * paths swept, identifiers that are not safe tokens replaced by a stable hash
 * (same source value -> same placeholder, so attribution survives redaction).
 */

export function legacyDigest(value: unknown): string {
  return createHash('sha256')
    .update(
      JSON.stringify(value, (_key, node: unknown) => {
        if (node && typeof node === 'object' && !Array.isArray(node)) {
          return Object.fromEntries(
            Object.entries(node).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          )
        }
        return node
      })
    )
    .digest('hex')
}

export function redactedToken(value: string): string {
  return `redacted-${legacyDigest(value).slice(0, 12)}`
}

/** Agent/model/session identifiers are single tokens; anything else is hashed. */
const SAFE_TOKEN = /^[\w@.:+-][\w@.:+/-]{0,127}$/
/** Absolute POSIX/Windows/home paths can name a machine layout; relative model ids may use `/`. */
const ABSOLUTE_PATH = /^(?:\/|~\/|[A-Za-z]:[\\/])/

export function sanitizeToken(value: string): string {
  const text = value.trim()
  if (!text) {
    return text
  }
  if (!SAFE_TOKEN.test(text) || ABSOLUTE_PATH.test(text) || text.includes('..')) {
    return redactedToken(redactDiagnostic(text, 512))
  }
  return text
}

export function sanitizeNullableToken(value: string | null): string | null {
  return value === null ? null : sanitizeToken(value)
}

/** 64-hex digests (legacy member/id hashes) pass through; definition ids must stay hex. */
export function sanitizeDigestId(value: string): string {
  return /^[a-f0-9]{64}$/.test(value) ? value : legacyDigest(value)
}

const PATH_SWEEP = /(?:[A-Za-z]:)?(?:\/[\w.@+-]+){2,}/g

export function sanitizeDiagnosticText(value: string): string {
  return redactDiagnostic(value, 512).replace(PATH_SWEEP, '[redacted-path]')
}

/** Short attribution form for panel transfer: never ship full session/member ids. */
export function displayId(value: string): string {
  const text = sanitizeToken(value)
  return text.length <= 18 ? text : `${text.slice(0, 8)}…${text.slice(-4)}`
}

/** Returns the stored form of one validated run; input is never mutated. */
export function sanitizeLegacyRun(run: LegacyRun): LegacyRun {
  return {
    ...run,
    runId: sanitizeToken(run.runId),
    workstreamId: sanitizeToken(run.workstreamId),
    definition: { kind: 'snapshot', id: sanitizeDigestId(run.definition.id) },
    stages: run.stages.map((stage) => ({
      ...stage,
      stageId: sanitizeToken(stage.stageId),
      status: sanitizeToken(stage.status),
      sessions: stage.sessions.map((session) => ({
        ...session,
        sessionId: sanitizeToken(session.sessionId),
        memberId:
          session.memberId === null || /^[a-f0-9]{64}$/.test(session.memberId)
            ? session.memberId
            : sanitizeToken(session.memberId),
        agent: sanitizeToken(session.agent),
        model: sanitizeNullableToken(session.model),
        usage: session.usage.map((sample) => ({
          ...sample,
          sampleId: sanitizeToken(sample.sampleId)
        }))
      })),
      decisions: stage.decisions.map((decision) => ({
        ...decision,
        id: sanitizeToken(decision.id),
        kind: sanitizeToken(decision.kind),
        state: sanitizeToken(decision.state),
        optionId: sanitizeNullableToken(decision.optionId)
      })),
      checks: stage.checks.map((check) => ({
        ...check,
        memberId: /^[a-f0-9]{64}$/.test(check.memberId)
          ? check.memberId
          : sanitizeToken(check.memberId),
        outcome: sanitizeToken(check.outcome),
        diagnostic: sanitizeDiagnosticText(check.diagnostic)
      }))
    }))
  }
}
