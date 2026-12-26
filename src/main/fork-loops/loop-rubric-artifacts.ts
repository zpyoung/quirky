import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import type {
  LoopObservation,
  ObservationValue
} from '../../shared/fork-loops/adaptive-observation'
import { withoutKnownCredentials } from '../../shared/fork-loops/loop-credential-redaction'
import type { LoopRubricArtifact } from '../../shared/fork-loops/loop-rubric'
import type { RubricArtifact } from '../../shared/fork-loops/rubric-assessment'
import { isUtf8ByteLengthWithinLimit } from '../../shared/utf8-byte-limits'
import { isMissingFilesystemError } from '../fork-heimdall/filesystem-error-code'
import { readHardenedReportBytes } from '../fork-heimdall/hardened-report-file-reader'
import { redactString } from '../observability/redactor'
import { evidenceText } from './loop-evidence-block'
import { isLoopFile } from './loop-iteration-evidence'
import type { LoopWorkspaceTarget } from './loop-notes-file'
import { readTreeText } from './loop-rubric-tree-text'

export const RUBRIC_ARTIFACT_MAX_BYTES = 32 * 1024
// observations keep this much, so a report reads the same in the round that ran it and later
const RUBRIC_CHECK_OUTPUT_CHARS = 4_000

/** The host's own run of a command, as it was measured on the state being judged. */
export type HostCheckReport = {
  signalId: string
  /** Null when the command has not run on this state. */
  value: ObservationValue | null
  outputTail: string | null
}

/** What commands printed, for a rubric that reads it as a test report. */
export function hostCheckReports(
  observations: readonly Pick<LoopObservation, 'signalId' | 'source' | 'value' | 'outputTail'>[]
): HostCheckReport[] {
  return observations.flatMap(({ signalId, source, value, outputTail }) =>
    source.kind === 'command' || source.kind === 'metric' ? [{ signalId, value, outputTail }] : []
  )
}

/** `digest` identifies the original text, before redaction. */
export type CollectedRubricArtifact = RubricArtifact & { digest: string | null }

type RubricArtifactSources = {
  workspace: LoopWorkspaceTarget
  /** Git trees around the work being judged; null where the host has none. */
  trees: { before: string | null; after: string | null }
  checks: readonly HostCheckReport[]
  /** Bounds all artifacts together, and not each one alone. */
  maxTotalBytes?: number
  /** Reads text files from this Git tree and not from the workspace. */
  textTree?: string
}

type Reading = { text: string } | { unavailable: string }

// the shared redactor misses names with a prefix, such as GITHUB_TOKEN or db_password, and options
const NAMED_SECRETS = [
  /\b([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS)(?:_[A-Z0-9_]+)?["']?[ \t]*[:=][ \t]*)(?:"[^"\n]*"|'[^'\n]*'|[^\s"']+)/g,
  /((?<![\w-])[a-z0-9_-]{0,64}[_-](?:token|secret|password|passwd|api[_-]?key|access[_-]key|private[_-]key)[ \t]*[:=][ \t]*)(?:"[^"\n]*"|'[^'\n]*'|[^\s"']+)/g,
  // camel case names a lot of ordinary code, so only a literal value counts there
  /((?:["']|(?<![\w-]))[\w-]{0,64}(?:token|secret|password|api[-_]?key)["']?[ \t]*[:=][ \t]*)(?:"[^"\n]*"|'[^'\n]*')/gi,
  /((?<![\w-])--?[A-Za-z0-9-]{0,64}(?:token|secret|password|api-?key)[ \t]+)(?:"[^"\n]*"|'[^'\n]*'|[^\s"']+)/gi
]
// what stands before each line's own text, which hides an assignment from the first pass
const LINE_MARK_CHARS = { text: 0, diff: 1, 'test-report': 2, screenshot: 0 }

/** `text` as a prompt may show it: without credentials or anything that reads as an evidence tag. */
export function rubricPromptText(text: string, kind: RubricArtifact['kind'] = 'text'): string {
  const mark = LINE_MARK_CHARS[kind]
  const redacted = redactString(withoutKnownCredentials(text))
  const byLine =
    mark === 0
      ? redacted
      : redacted
          .split('\n')
          .map((line) => `${line.slice(0, mark)}${redactString(line.slice(mark))}`)
          .join('\n')
  return evidenceText(
    NAMED_SECRETS.reduce((shown, secret) => shown.replace(secret, '$1[redacted]'), byLine)
  )
}

async function readWorkspaceText(
  { workspacePath }: LoopWorkspaceTarget,
  path: string,
  maxBytes: number
): Promise<Reading> {
  try {
    const root = await realpath(workspacePath)
    let file: string
    try {
      file = await realpath(join(root, path))
    } catch (error) {
      return { unavailable: isMissingFilesystemError(error) ? 'not_found' : 'unreadable' }
    }
    const inside = relative(root, file).split(sep)
    // a link can point at a private file, whose text would then go to the assessor's provider
    if (inside[0] === '..' || inside.some((part) => part.toLowerCase() === '.git')) {
      return { unavailable: 'outside_workspace' }
    }
    if (isLoopFile(inside.join('/').toLowerCase())) {
      return { unavailable: 'worker_notes' }
    }
    const bytes = await readHardenedReportBytes({
      reportPath: file,
      authorityRoot: root,
      maxBytes
    })
    if ('ok' in bytes) {
      const codes = { missing: 'not_found', oversize: 'too_large', malformed: 'not_a_regular_file' }
      return { unavailable: codes[bytes.reason] }
    }
    if (bytes.binary) {
      return { unavailable: 'not_text' }
    }
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes.buffer) }
  } catch (error) {
    return { unavailable: error instanceof TypeError ? 'not_text' : 'unreadable' }
  }
}

async function readDiff({ workspace, trees }: RubricArtifactSources): Promise<Reading> {
  if (workspace.kind !== 'git' || !workspace.runGit || !trees.before || !trees.after) {
    return { unavailable: 'changes_unmeasured' }
  }
  try {
    const { stdout } = await workspace.runGit([
      'diff',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      trees.before,
      trees.after,
      '--',
      ':(top)',
      ':(top,exclude).quirky/loops'
    ])
    return { text: stdout }
  } catch {
    return { unavailable: 'unreadable' }
  }
}

function checkStatus(value: ObservationValue | null): string {
  switch (value?.kind) {
    case 'pass':
      return 'passed'
    case 'fail':
      return `failed${value.detail ? ` (${value.detail})` : ''}`
    case 'reading':
      return `measured ${value.value} ${value.unit}`
    default:
      return value ? 'could not be run' : 'has not run'
  }
}

/** Marks each line as the command's own, so it can't pass for a status the host wrote. */
function printedLines(output: string): string {
  return output
    .split(/\r\n|[\n\r\u2028\u2029]/)
    .map((line) => `| ${line}`)
    .join('\n')
}

function readCheckOutput(checks: readonly HostCheckReport[]): Reading {
  if (!checks.some(({ value }) => value && value.kind !== 'unknown')) {
    return { unavailable: 'check_not_run' }
  }
  const statuses = checks.map(({ signalId, value }) => `Check ${signalId} ${checkStatus(value)}.`)
  const outputs = checks.flatMap(({ signalId, outputTail }) => {
    const output = outputTail?.slice(-RUBRIC_CHECK_OUTPUT_CHARS).trim()
    return output ? [`Output of ${signalId}:\n${printedLines(output)}`] : []
  })
  // statuses first, because redacting an output that ends in `password:` can take the next word too
  return { text: [statuses.join('\n'), ...outputs].join('\n\n') }
}

function read(
  selected: LoopRubricArtifact,
  sources: RubricArtifactSources,
  maxBytes: number
): Promise<Reading> {
  switch (selected.kind) {
    case 'text':
      return sources.textTree !== undefined && sources.workspace.runGit
        ? readTreeText(sources.workspace.runGit, sources.textTree, selected.path, maxBytes)
        : readWorkspaceText(sources.workspace, selected.path, maxBytes)
    case 'diff':
      return readDiff(sources)
    case 'test-report':
      return Promise.resolve(readCheckOutput(sources.checks))
    case 'screenshot':
      return Promise.resolve({ unavailable: 'unsupported_kind' })
  }
}

/**
 * Reads the evidence a rubric selects. What can't be read, or is too large to show whole, is
 * unavailable with a code and is never cut short. `text` is exactly what the prompt shows, so a
 * quote can be checked against it.
 */
export async function collectRubricArtifacts(
  selection: readonly LoopRubricArtifact[],
  sources: RubricArtifactSources
): Promise<CollectedRubricArtifact[]> {
  const collected: CollectedRubricArtifact[] = []
  let left = sources.maxTotalBytes ?? null
  for (const selected of selection) {
    const { id, kind } = selected
    const maxBytes = left ?? RUBRIC_ARTIFACT_MAX_BYTES
    const reading = await read(selected, sources, maxBytes)
    if ('unavailable' in reading) {
      collected.push({ id, kind, text: null, digest: null, unavailable: reading.unavailable })
      continue
    }
    const digest = createHash('sha256').update(reading.text).digest('hex')
    const fits = isUtf8ByteLengthWithinLimit(reading.text, maxBytes)
    if (left !== null && fits) {
      left -= Buffer.byteLength(reading.text)
    }
    collected.push({
      id,
      kind,
      digest,
      text: fits ? rubricPromptText(reading.text, kind) : null,
      unavailable: fits ? null : 'too_large'
    })
  }
  return collected
}
