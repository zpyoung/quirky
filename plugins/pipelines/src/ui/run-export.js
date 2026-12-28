import { pickRunDetailLocale } from './run-detail-locales.js'
import { fillText } from './test-commands-view.js'

// Only these summary fields may leave the panel. Anything else a run summary
// grows later stays home until it is reviewed for export here.
const SUMMARY_FIELDS = [
  'runId',
  'scopeId',
  'pipelineId',
  'pipelineName',
  'oneOff',
  'status',
  'currentStageId',
  'revision',
  'definition',
  'startedAt',
  'updatedAt',
  'finishedAt',
  'archivedAt',
  'coverage',
  'cost'
]

const DEFINITION_FIELDS = ['kind', 'id', 'revision', 'digest']
const COST_FIELDS = ['currency', 'micros', 'quality']

// Mirrors the worker's diagnostic redaction for the few free-text words a
// summary can carry (a pipeline name). Paths and credential-shaped text go.
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{16,}\b/g,
  /\bnpm_[A-Za-z0-9]{30,}\b/g,
  /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g
]

function scrubText(value) {
  let text = String(value ?? '')
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, '[redacted]')
  }
  text = text.replace(
    /\b(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)["']?\s*[:=]\s*(?:"(?:[^"\\]|\\.){4,}"|'(?:[^'\\]|\\.){4,}'|[^\s'",;\\]{4,})/gi,
    '[redacted]'
  )
  // Absolute POSIX or Windows paths name the host's folders; a summary never
  // needs one. Keep folder: IDs (they hold no name) readable.
  text = text.replace(
    /(^|[\s:·])(\/(?:[\w.-]+\/)+[\w.-]*|[A-Za-z]:(?:\\[\w.-]+)+)/g,
    (_match, prefix) => `${prefix}[redacted-path]`
  )
  return text.slice(0, 512)
}

function pick(record, fields) {
  const out = {}
  for (const field of fields) {
    if (record?.[field] !== undefined) {
      out[field] = record[field]
    }
  }
  return out
}

/** One run summary reduced to the fields safe to export, with free text scrubbed. */
export function redactedRunSummary(run) {
  const summary = pick(run, SUMMARY_FIELDS)
  if (typeof summary.pipelineName === 'string') {
    summary.pipelineName = scrubText(summary.pipelineName)
  }
  if (typeof summary.scopeId === 'string') {
    summary.scopeId = scrubText(summary.scopeId)
  }
  if (summary.definition && typeof summary.definition === 'object') {
    summary.definition = pick(summary.definition, DEFINITION_FIELDS)
  }
  if (summary.cost && typeof summary.cost === 'object') {
    summary.cost = pick(summary.cost, COST_FIELDS)
  }
  return summary
}

/** The JSON text an Export click delivers: redacted summaries, newest first as listed. */
export function runSummariesJson(runs) {
  return JSON.stringify({ runs: (runs || []).map(redactedRunSummary) }, null, 2)
}

function defaultDownload(text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = 'pipeline-runs.json'
    link.click()
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * Delivers the export without pretending a sandboxed panel downloaded a file.
 * It tries a download, then always leaves the JSON in a selectable box the
 * owner can copy by hand. `download` is injectable for tests.
 */
export function deliverRunExport(view, { runs, slot, lang, download } = {}) {
  const { el } = view
  const rt = pickRunDetailLocale(
    lang ?? (typeof navigator !== 'undefined' ? navigator.language : 'en')
  )
  const text = runSummariesJson(runs)
  let downloaded = true
  try {
    ;(download ?? defaultDownload)(text)
  } catch {
    downloaded = false
  }
  const box = el('textarea', {
    className: 'run-export-json',
    'aria-label': rt.exportJsonLabel,
    readonly: true,
    rows: 8
  })
  box.value = text
  const note = el('p', {
    className: 'run-export-note',
    role: 'status',
    text: downloaded
      ? `${fillText(rt.runCount, { count: (runs || []).length })} · ${rt.exportSelectHint}`
      : rt.exportSelectHint
  })
  slot.replaceChildren(note, box)
  box.addEventListener('focus', () => box.select())
  return { text, downloaded }
}
