/**
 * Standalone offline exporter for legacy native pipeline history.
 *
 * Usage (Node >= 23.6, from anywhere; no install needed):
 *   node legacy-history-export.ts <legacy-pipelines.sqlite> <out-prefix> [--max-bytes N] [--force]
 * Example:
 *   node legacy-history-export.ts ~/quirky-profile/history/pipelines.sqlite ~/legacy-history
 *
 * Writes <out-prefix>.json when everything fits one part, otherwise
 * <out-prefix>.part-001.json, .part-002.json, ... Each part is a complete,
 * importable envelope (subset of ledgers, or a slice of one ledger's runs).
 * Default part cap is 32768 bytes (--max-bytes overrides, lower bound 4096),
 * because the panel bridge rejects messages over 64 KiB.
 *
 * This file is deliberately self-contained (node builtins only, erasable TS)
 * so it runs outside the plugin bundle/sandbox. It opens the legacy database
 * read-only, runs ONE fixed prepared SELECT, and treats every cell as data:
 * imported SQL is never executed. It never writes to the legacy database.
 */
import { DatabaseSync } from 'node:sqlite'
import { existsSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'

export const LEGACY_EXPORT_FORMAT = 'quirky-pipelines-legacy-history'
export const DEFAULT_MAX_PART_BYTES = 32 * 1024
const MIN_MAX_PART_BYTES = 4096
const ENVELOPE_OVERHEAD_BYTES = 320

export type LegacyStreamRow = { host: string; project: string; id: string; body: string }
export type ExportedLedger = {
  version: 1
  ownerHostId: string
  projectId: string
  workstreamId: string
  sequence: number
  runs: Record<string, unknown>[]
}
type AnyRecord = Record<string, unknown>

function isRecord(value: unknown): value is AnyRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength
}
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, node: unknown) => {
    if (isRecord(node)) {
      return Object.fromEntries(
        Object.entries(node).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      )
    }
    return node
  })
}
export function legacyExportPartId(ledgers: readonly ExportedLedger[]): string {
  const fingerprint = ledgers.map((l) => [l.ownerHostId, l.projectId, l.workstreamId, l.sequence])
  return createHash('sha256').update(canonical(fingerprint)).digest('hex')
}

/** Validates stream rows the way the legacy store's load() did: scope must match the row. */
export function rowsToLedgers(rows: readonly LegacyStreamRow[]): {
  ledgers: ExportedLedger[]
  skipped: number
  reasons: Record<string, number>
} {
  const ledgers: ExportedLedger[] = []
  const reasons: Record<string, number> = {}
  const skip = (reason: string) => {
    reasons[reason] = (reasons[reason] ?? 0) + 1
  }
  for (const row of rows) {
    let body: unknown
    try {
      body = JSON.parse(row.body)
    } catch {
      skip('invalid_json')
      continue
    }
    if (
      !isRecord(body) ||
      body.version !== 1 ||
      body.ownerHostId !== row.host ||
      body.projectId !== row.project ||
      body.workstreamId !== row.id ||
      typeof body.sequence !== 'number' ||
      !Number.isInteger(body.sequence) ||
      body.sequence < 0 ||
      !Array.isArray(body.runs)
    ) {
      skip('scope_mismatch')
      continue
    }
    if (body.runs.some((run) => !isRecord(run) || run.workstreamId !== row.id)) {
      skip('scope_mismatch')
      continue
    }
    ledgers.push({
      version: 1,
      ownerHostId: row.host,
      projectId: row.project,
      workstreamId: row.id,
      sequence: body.sequence,
      runs: body.runs
    })
  }
  const skipped = Object.values(reasons).reduce((sum, n) => sum + n, 0)
  return { ledgers, skipped, reasons }
}

function fragmentLedger(
  ledger: ExportedLedger,
  maxBytes: number,
  oversized: { count: number }
): ExportedLedger[] {
  const base = {
    version: 1 as const,
    ownerHostId: ledger.ownerHostId,
    projectId: ledger.projectId,
    workstreamId: ledger.workstreamId,
    sequence: ledger.sequence
  }
  const size = (runs: readonly AnyRecord[]) =>
    byteLength(JSON.stringify({ ...base, runs })) + ENVELOPE_OVERHEAD_BYTES
  const fragments: ExportedLedger[] = []
  let current: AnyRecord[] = []
  const flush = () => {
    if (current.length) {
      fragments.push({ ...base, runs: current })
    }
    current = []
  }
  for (const run of ledger.runs) {
    if (size([...current, run]) <= maxBytes) {
      current.push(run)
      continue
    }
    flush()
    if (size([run]) <= maxBytes) {
      current = [run]
      continue
    }
    // One run alone exceeds the cap: slice it by stages (same run metadata).
    const stages = Array.isArray(run.stages) ? run.stages.filter(isRecord) : []
    let stageRun: AnyRecord[] = []
    const flushStages = () => {
      if (stageRun.length) {
        fragments.push({ ...base, runs: [{ ...run, stages: stageRun }] })
        stageRun = []
      }
    }
    for (const stage of stages) {
      const candidate = { ...run, stages: [...stageRun, stage] }
      if (size([candidate]) <= maxBytes) {
        stageRun.push(stage)
        continue
      }
      flushStages()
      if (size([{ ...run, stages: [stage] }]) <= maxBytes) {
        stageRun = [stage]
      } else {
        oversized.count++
        fragments.push({ ...base, runs: [{ ...run, stages: [stage] }] })
      }
    }
    flushStages()
  }
  flush()
  return fragments
}

export function buildExportParts(
  ledgers: readonly ExportedLedger[],
  opts: { exportedAt: string; fileName: string; maxBytes?: number }
): { files: { suffix: string; text: string }[]; oversizedStages: number; partId: string } {
  const maxBytes = Math.max(MIN_MAX_PART_BYTES, opts.maxBytes ?? DEFAULT_MAX_PART_BYTES)
  const oversized = { count: 0 }
  const fragments = ledgers.flatMap((ledger) => fragmentLedger(ledger, maxBytes, oversized))
  const partId = legacyExportPartId(ledgers)
  const groups: ExportedLedger[][] = []
  let group: ExportedLedger[] = []
  const groupSize = (items: readonly ExportedLedger[]) =>
    byteLength(JSON.stringify(items)) + ENVELOPE_OVERHEAD_BYTES
  for (const fragment of fragments) {
    // the importer reads a workstream once per part and refuses a second copy of it.
    const isNamed = group.some(
      ({ ownerHostId, workstreamId }) =>
        ownerHostId === fragment.ownerHostId && workstreamId === fragment.workstreamId
    )
    if (isNamed || (group.length && groupSize([...group, fragment]) > maxBytes)) {
      groups.push(group)
      group = []
    }
    group.push(fragment)
  }
  if (group.length || groups.length === 0) {
    groups.push(group)
  }
  const total = groups.length
  const files = groups.map((items, index) => {
    const envelope = {
      format: LEGACY_EXPORT_FORMAT,
      version: 1,
      exportedAt: opts.exportedAt,
      source: { kind: 'legacy-sqlite', fileName: opts.fileName },
      ...(total > 1 ? { part: { index: index + 1, total, id: partId } } : {}),
      ledgers: items
    }
    return {
      suffix: total > 1 ? `.part-${String(index + 1).padStart(3, '0')}.json` : '.json',
      text: JSON.stringify(envelope)
    }
  })
  return { files, oversizedStages: oversized.count, partId }
}

export function parseExportArgs(
  argv: readonly string[]
): { dbPath: string; outPrefix: string; maxBytes: number; force: boolean } | { error: string } {
  const positional: string[] = []
  let maxBytes = DEFAULT_MAX_PART_BYTES
  let force = false
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--force') {
      force = true
    } else if (argv[i] === '--max-bytes') {
      const value = Number(argv[i + 1])
      if (!Number.isInteger(value) || value < MIN_MAX_PART_BYTES) {
        return { error: `--max-bytes must be an integer >= ${MIN_MAX_PART_BYTES}` }
      }
      maxBytes = value
      i++
    } else if (!argv[i].startsWith('--')) {
      positional.push(argv[i])
    }
  }
  if (positional.length !== 2) {
    return {
      error:
        'usage: legacy-history-export <legacy-pipelines.sqlite> <out-prefix> [--max-bytes N] [--force]'
    }
  }
  return { dbPath: positional[0], outPrefix: positional[1], maxBytes, force }
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  const parsed = parseExportArgs(argv)
  if ('error' in parsed) {
    console.error(parsed.error)
    return 2
  }
  let db: DatabaseSync
  try {
    db = new DatabaseSync(parsed.dbPath, { readOnly: true })
  } catch {
    console.error('legacy_export_failed: could not open the database read-only (check the path)')
    return 1
  }
  let rows: LegacyStreamRow[] = []
  try {
    const found = db
      .prepare('SELECT host, project, id, body FROM streams ORDER BY host, project, id')
      .all()
    rows = found.map((row) => ({
      host: String(row.host),
      project: String(row.project),
      id: String(row.id),
      body: String(row.body)
    }))
  } catch {
    console.error('legacy_export_failed: no readable streams table in that database')
    db.close()
    return 1
  }
  db.close()
  const { ledgers, skipped, reasons } = rowsToLedgers(rows)
  const { files, oversizedStages } = buildExportParts(ledgers, {
    exportedAt: new Date().toISOString(),
    fileName: basename(parsed.dbPath),
    maxBytes: parsed.maxBytes
  })
  for (const file of files) {
    const target = `${parsed.outPrefix}${file.suffix}`
    if (existsSync(target) && !parsed.force) {
      console.error(`legacy_export_failed: ${target} exists (use --force to overwrite)`)
      return 1
    }
    writeFileSync(target, file.text, { encoding: 'utf8', mode: 0o600 })
  }
  const reasonSummary = Object.entries(reasons)
    .map(([k, v]) => `${k}:${v}`)
    .join(', ')
  console.log(
    `exported ${ledgers.length} ledger(s) in ${files.length} part(s) of at most ${parsed.maxBytes} bytes; skipped ${skipped} row(s)${skipped ? ` (${reasonSummary})` : ''}${oversizedStages ? `; warning: ${oversizedStages} stage(s) exceed one part and were emitted alone` : ''}`
  )
  return 0
}

const entry = process.argv[1]
if (entry && import.meta.url === pathToFileURL(entry).href) {
  process.exit(main())
}
