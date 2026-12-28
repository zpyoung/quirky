import {
  MAX_CHECKS_PER_STAGE,
  MAX_DECISIONS_PER_STAGE,
  MAX_LEGACY_EXPORT_BYTES,
  MAX_SESSIONS_PER_STAGE,
  MAX_STAGES_PER_RUN,
  MAX_STREAMS_PER_PROJECT,
  MAX_USAGE_PER_SESSION,
  legacyExportEnvelopeSchema,
  legacyLedgerSchema,
  type LegacyLedger,
  type LegacyRun
} from './legacy-history-schema'
import { legacyDigest, sanitizeLegacyRun } from './legacy-history-redact'

/**
 * Pure import planning for one export part: byte cap, envelope check, per-ledger
 * quarantine, sanitization, sequence/stale/conflict rules, and an idempotent
 * merge ported from the legacy store. No database, filesystem, or network here;
 * the store applies the returned writes in one transaction.
 */

export type LegacyQuarantine = { ledgerIndex: number; reason: string }
export type LegacyExistingStream = { sequence: number; digest: string; runs: LegacyRun[] }
export type LegacyStreamWrite = {
  ownerHostId: string
  workstreamId: string
  sequence: number
  runs: LegacyRun[]
  digest: string
}
export type LegacyImportSummary = {
  bytes: number
  ledgersAccepted: number
  ledgersUnchanged: number
  ledgersSkipped: number
  runsImported: number
  runsUnchanged: number
  runsSkipped: number
  staleLedgers: number
  conflicts: number
  quarantined: LegacyQuarantine[]
}
export type LegacyImportPlan = { summary: LegacyImportSummary; writes: LegacyStreamWrite[] }

export function legacyStreamKey(ownerHostId: string, workstreamId: string): string {
  return JSON.stringify([ownerHostId, workstreamId])
}

export function legacyExportByteLength(text: string): number {
  // UTF-8 bytes are never fewer than UTF-16 code units, so this rejects most
  // oversized input before paying for an exact count.
  if (text.length > MAX_LEGACY_EXPORT_BYTES) {
    return text.length
  }
  return new TextEncoder().encode(text).byteLength
}

export function parseLegacyExport(text: string): {
  exportedAt: string
  ledgers: LegacyLedger[]
  quarantined: LegacyQuarantine[]
} {
  if (legacyExportByteLength(text) > MAX_LEGACY_EXPORT_BYTES) {
    throw new Error('legacy_export_too_large')
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('legacy_export_invalid')
  }
  const envelope = legacyExportEnvelopeSchema.safeParse(raw)
  if (!envelope.success) {
    throw new Error('legacy_export_invalid')
  }
  const ledgers: LegacyLedger[] = []
  const quarantined: LegacyQuarantine[] = []
  const seen = new Set<string>()
  envelope.data.ledgers.forEach((item, ledgerIndex) => {
    const parsed = legacyLedgerSchema.safeParse(item)
    if (!parsed.success) {
      quarantined.push({ ledgerIndex, reason: 'invalid_ledger' })
      return
    }
    const ledger = parsed.data
    if (ledger.runs.some((run) => run.workstreamId !== ledger.workstreamId)) {
      quarantined.push({ ledgerIndex, reason: 'scope_mismatch' })
      return
    }
    const key = legacyStreamKey(ledger.ownerHostId, ledger.workstreamId)
    if (seen.has(key)) {
      quarantined.push({ ledgerIndex, reason: 'duplicate_ledger' })
      return
    }
    seen.add(key)
    ledgers.push(ledger)
  })
  return { exportedAt: envelope.data.exportedAt, ledgers, quarantined }
}

function pushUnique<T>(target: T[], items: readonly T[], cap: number): void {
  const seen = new Set(target.map((item) => legacyDigest(item)))
  for (const item of items) {
    const key = legacyDigest(item)
    if (!seen.has(key) && target.length < cap) {
      target.push(structuredClone(item))
      seen.add(key)
    }
  }
}

/** Legacy merge semantics, made idempotent: re-importing the same runs changes nothing. */
export function mergeLegacyRuns(
  existing: readonly LegacyRun[],
  incoming: readonly LegacyRun[]
): { runs: LegacyRun[]; imported: number; unchanged: number } {
  const runs = structuredClone(existing) as LegacyRun[]
  let imported = 0
  let unchanged = 0
  for (const delta of incoming) {
    const index = runs.findIndex((run) => run.runId === delta.runId)
    if (index === -1) {
      runs.push(structuredClone(delta))
      imported++
      continue
    }
    const current = runs[index]
    const merged = structuredClone(current)
    const { stages, ...metadata } = delta
    Object.assign(merged, { ...metadata, revision: Math.max(current.revision, metadata.revision) })
    for (const stage of stages) {
      const target = merged.stages.find((s) => s.stageId === stage.stageId)
      if (!target) {
        if (merged.stages.length < MAX_STAGES_PER_RUN) {
          merged.stages.push(structuredClone(stage))
        }
        continue
      }
      const { sessions, decisions, checks, ...fields } = stage
      Object.assign(target, fields)
      pushUnique(target.checks, checks, MAX_CHECKS_PER_STAGE)
      pushUnique(target.decisions, decisions, MAX_DECISIONS_PER_STAGE)
      for (const binding of sessions) {
        const found = target.sessions.find(
          (s) =>
            s.sessionId === binding.sessionId &&
            s.memberId === binding.memberId &&
            s.startedAt === binding.startedAt &&
            s.round === binding.round &&
            s.role === binding.role
        )
        if (found) {
          found.endedAt = binding.endedAt
          found.outcome = binding.outcome
          for (const sample of binding.usage) {
            const existingSample = found.usage.find((u) => u.sampleId === sample.sampleId)
            if (existingSample) {
              if (sample.revision > existingSample.revision) {
                Object.assign(existingSample, sample)
              }
            } else if (found.usage.length < MAX_USAGE_PER_SESSION) {
              found.usage.push(structuredClone(sample))
            }
          }
        } else if (target.sessions.length < MAX_SESSIONS_PER_STAGE) {
          target.sessions.push(structuredClone(binding))
        }
      }
    }
    if (legacyDigest(merged) === legacyDigest(current)) {
      unchanged++
    } else {
      runs[index] = merged
      imported++
    }
  }
  return { runs, imported, unchanged }
}

export function planLegacyImport(input: {
  projectKey: string
  sourceRepoIds?: readonly string[]
  exportText: string
  optIn: boolean
  existing: ReadonlyMap<string, LegacyExistingStream>
}): LegacyImportPlan {
  if (!input.optIn) {
    throw new Error('legacy_import_not_confirmed')
  }
  const bytes = legacyExportByteLength(input.exportText)
  const parsed = parseLegacyExport(input.exportText)
  const summary: LegacyImportSummary = {
    bytes,
    ledgersAccepted: 0,
    ledgersUnchanged: 0,
    ledgersSkipped: parsed.quarantined.length,
    runsImported: 0,
    runsUnchanged: 0,
    runsSkipped: 0,
    staleLedgers: 0,
    conflicts: 0,
    quarantined: [...parsed.quarantined]
  }
  // Quarantined ledgers still had runs; count them as skipped when we can see a shape.
  const writes: LegacyStreamWrite[] = []
  const newStreams = new Set<string>()
  parsed.ledgers.forEach((ledger, position) => {
    const key = legacyStreamKey(ledger.ownerHostId, ledger.workstreamId)
    const skip = (reason: string) => {
      summary.ledgersSkipped++
      summary.runsSkipped += ledger.runs.length
      summary.quarantined.push({ ledgerIndex: position, reason })
    }
    // Native Git runs were keyed by anchor repo ID, not the durable project key.
    if (ledger.projectId !== input.projectKey && !input.sourceRepoIds?.includes(ledger.projectId)) {
      skip('project_mismatch')
      return
    }
    const current = input.existing.get(key)
    if (!current && input.existing.size + newStreams.size >= MAX_STREAMS_PER_PROJECT) {
      skip('stream_cap')
      return
    }
    if (current && ledger.sequence < current.sequence) {
      summary.staleLedgers++
      summary.ledgersSkipped++
      summary.runsSkipped += ledger.runs.length
      return
    }
    const sanitized = ledger.runs.map(sanitizeLegacyRun)
    const merged = mergeLegacyRuns(current?.runs ?? [], sanitized)
    const digest = legacyDigest(merged.runs)
    if (current && ledger.sequence === current.sequence && digest !== current.digest) {
      // A part of the same export may carry the next slice of runs/stages at the
      // same sequence. That is accepted only when every overlapping run/stage is
      // identical; anything else is a conflicting history for this sequence.
      const compatible = sanitized.every((incoming) => {
        const existingRun = current.runs.find((r) => r.runId === incoming.runId)
        if (!existingRun) {
          return true
        }
        const { stages: _inStages, ...incomingMeta } = incoming
        const { stages: _exStages, ...existingMeta } = existingRun
        if (legacyDigest(incomingMeta) !== legacyDigest(existingMeta)) {
          return false
        }
        return incoming.stages.every((stage) => {
          const existingStage = existingRun.stages.find((s) => s.stageId === stage.stageId)
          return !existingStage || legacyDigest(existingStage) === legacyDigest(stage)
        })
      })
      if (!compatible) {
        summary.conflicts++
        summary.ledgersSkipped++
        summary.runsSkipped += ledger.runs.length
        return
      }
    }
    if (current && digest === current.digest) {
      summary.ledgersUnchanged++
      summary.runsUnchanged += merged.runs.length
      if (ledger.sequence > current.sequence) {
        writes.push({
          ownerHostId: ledger.ownerHostId,
          workstreamId: ledger.workstreamId,
          sequence: ledger.sequence,
          runs: merged.runs,
          digest
        })
      }
      return
    }
    summary.ledgersAccepted++
    summary.runsImported += merged.imported
    summary.runsUnchanged += merged.unchanged
    if (!current) {
      newStreams.add(key)
    }
    writes.push({
      ownerHostId: ledger.ownerHostId,
      workstreamId: ledger.workstreamId,
      sequence: ledger.sequence,
      runs: merged.runs,
      digest
    })
  })
  summary.quarantined = summary.quarantined.slice(0, 20)
  return { summary, writes }
}
