import type { ResourceFrame, ResourceRecord } from '../../packages/plugin-sdk/live-resources'
import { PRIVATE_KEY_PATTERN, sanitizeCrashReportString } from '../../shared/crash-report-redaction'
import {
  withoutKnownCredentials,
  withoutNamedCredentials
} from '../../shared/fork-loops/loop-credential-redaction'

/** The patterns can backtrack, so a longer line is withheld instead of being searched. */
const MAX_SEARCHED_LINE = 4096
const FILE_URL_PATTERN = /\bfile:\/{2}[^\s"'`<>)]*/gi

function redactLine(line: string): string {
  if (line.length > MAX_SEARCHED_LINE) {
    return '[redacted-long-line]'
  }
  const withoutFileUrls = line.replace(FILE_URL_PATTERN, '[redacted-path]')
  return sanitizeCrashReportString(
    withoutNamedCredentials(withoutKnownCredentials(withoutFileUrls)),
    Infinity
  )
}

export function redactPathsAndSecrets(text: string): string {
  return text
    .replace(PRIVATE_KEY_PATTERN, '[redacted-secret]')
    .split('\n')
    .map(redactLine)
    .join('\n')
}

function redactValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return redactPathsAndSecrets(value)
  }
  if (Array.isArray(value)) {
    return value.map(redactValue)
  }
  return typeof value === 'object' && value !== null ? redactObject(value) : value
}

function redactObject(value: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(value).map(([name, child]) => [name, redactValue(child)])
  )
}

function redactRecord({ id, value }: ResourceRecord): ResourceRecord {
  return { id, value: redactObject(value) }
}

/** A provider picks which fields may travel, but it can still put a path or token in one. */
export function redactFrame(frame: ResourceFrame): ResourceFrame {
  switch (frame.kind) {
    case 'snapshot':
      return { ...frame, records: frame.records.map(redactRecord) }
    case 'change':
      return { ...frame, changed: frame.changed.map(redactRecord) }
    case 'closed':
      return frame
  }
}

/** What a plugin throws reaches its caller with the worker's stack, which names files on this host. */
export function pairedDeviceError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error)
  const shown = redactPathsAndSecrets(message)
  return error instanceof Error && shown === message ? error : new Error(shown)
}
