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
import {
  RUBRIC_PICTURE_MAX_BYTES,
  RUBRIC_PICTURES_MAX_BYTES,
  rubricPictureOf,
  type RubricPicture
} from './loop-rubric-picture'
import { readTreeBytes, readTreeText } from './loop-rubric-tree-file'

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

/** `digest` identifies the original, before any redaction of text. */
export type CollectedRubricArtifact = RubricArtifact & {
  digest: string | null
  /** Set on every screenshot that is available. */
  picture?: RubricPicture
}

type RubricArtifactSources = {
  workspace: LoopWorkspaceTarget
  /** Git trees around the work being judged; null where the host has none. */
  trees: { before: string | null; after: string | null }
  checks: readonly HostCheckReport[]
  /** Bounds all text together, and not each artifact alone. */
  maxTotalBytes?: number
  /** Reads files from this Git tree and not from the workspace. */
  fileTree?: string
}

type Unavailable = { unavailable: string }
type TextReading = { text: string } | Unavailable
type PictureReading = { picture: RubricPicture; bytes: Buffer } | Unavailable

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

async function readWorkspaceBytes(
  { workspacePath }: LoopWorkspaceTarget,
  path: string,
  maxBytes: number
): Promise<{ bytes: Buffer; isBinary: boolean } | Unavailable> {
  try {
    const root = await realpath(workspacePath)
    let file: string
    try {
      file = await realpath(join(root, path))
    } catch (error) {
      return { unavailable: isMissingFilesystemError(error) ? 'not_found' : 'unreadable' }
    }
    const inside = relative(root, file).split(sep)
    // a link can point at a private file, which would then go to the assessor's provider
    if (inside[0] === '..' || inside.some((part) => part.toLowerCase() === '.git')) {
      return { unavailable: 'outside_workspace' }
    }
    if (isLoopFile(inside.join('/').toLowerCase())) {
      return { unavailable: 'worker_notes' }
    }
    const read = await readHardenedReportBytes({
      reportPath: file,
      authorityRoot: root,
      maxBytes
    })
    if ('ok' in read) {
      const codes = { missing: 'not_found', oversize: 'too_large', malformed: 'not_a_regular_file' }
      return { unavailable: codes[read.reason] }
    }
    return { bytes: read.buffer, isBinary: read.binary }
  } catch {
    return { unavailable: 'unreadable' }
  }
}

async function readText(
  { workspace, fileTree }: RubricArtifactSources,
  path: string,
  maxBytes: number
): Promise<TextReading> {
  if (fileTree !== undefined && workspace.runGit) {
    return readTreeText(workspace.runGit, fileTree, path, maxBytes)
  }
  const read = await readWorkspaceBytes(workspace, path, maxBytes)
  if ('unavailable' in read) {
    return read
  }
  try {
    return read.isBinary
      ? { unavailable: 'not_text' }
      : { text: new TextDecoder('utf-8', { fatal: true }).decode(read.bytes) }
  } catch {
    return { unavailable: 'not_text' }
  }
}

async function readPicture(
  { workspace, fileTree }: RubricArtifactSources,
  path: string,
  maxBytes: number
): Promise<PictureReading> {
  const read =
    fileTree === undefined
      ? await readWorkspaceBytes(workspace, path, maxBytes)
      : await readTreeBytes(workspace, fileTree, path, maxBytes)
  if ('unavailable' in read) {
    return read
  }
  const { bytes } = read
  const judged = rubricPictureOf(bytes)
  return 'unavailable' in judged ? judged : { ...judged, bytes }
}

async function readDiff({ workspace, trees }: RubricArtifactSources): Promise<TextReading> {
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

function readCheckOutput(checks: readonly HostCheckReport[]): TextReading {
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

function readAsText(
  selected: Exclude<LoopRubricArtifact, { kind: 'screenshot' }>,
  sources: RubricArtifactSources,
  maxBytes: number
): Promise<TextReading> {
  switch (selected.kind) {
    case 'text':
      return readText(sources, selected.path, maxBytes)
    case 'diff':
      return readDiff(sources)
    case 'test-report':
      return Promise.resolve(readCheckOutput(sources.checks))
  }
}

function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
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
  let pictureBytesLeft = RUBRIC_PICTURES_MAX_BYTES
  for (const selected of selection) {
    const { id, kind } = selected
    const absent = ({ unavailable }: Unavailable): CollectedRubricArtifact => ({
      id,
      kind,
      text: null,
      digest: null,
      unavailable
    })
    if (selected.kind === 'screenshot') {
      const maxPictureBytes = Math.min(RUBRIC_PICTURE_MAX_BYTES, pictureBytesLeft)
      const seen = await readPicture(sources, selected.path, maxPictureBytes)
      if ('unavailable' in seen) {
        collected.push(absent(seen))
        continue
      }
      const { picture, bytes } = seen
      pictureBytesLeft -= bytes.length
      collected.push({ id, kind, text: null, digest: sha256(bytes), unavailable: null, picture })
      continue
    }
    const maxBytes = left ?? RUBRIC_ARTIFACT_MAX_BYTES
    const reading = await readAsText(selected, sources, maxBytes)
    if ('unavailable' in reading) {
      collected.push(absent(reading))
      continue
    }
    const digest = sha256(reading.text)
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
