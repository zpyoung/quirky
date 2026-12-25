// What a finished call put into the context: file lines that Pi's own `read` gave, or an output that
// was read back. Sizes and keyed fingerprints only.

import type { Known, TrajectoryContext } from '@quirky/plugin-sdk/trajectory'
import { textDigest, trajectoryFingerprint } from '@quirky/plugin-sdk/trajectory-fingerprint'
import { RECALL_TOOL } from './output-shortening'
import { amount, list, member, text } from './pi-event-values'
import { filePrint, isBuiltIn } from './pi-file-edits'
import { outputOperation, outputPrint } from './request-fingerprints'

type ReadContent = NonNullable<TrajectoryContext['result']>

const READ_TOOL = 'read'
const RECALLED = /^Lines \d+-\d+ of \d+ from operation ([a-f0-9]{16}), .*revision ([a-f0-9]{12})\b/
const NOT_TEXT = { unknown: 'not_text' } as const

/** A recall names a revision by its first twelve digits, so a read does too. */
const revisionPrint = (key: string, revision: string): string =>
  trajectoryFingerprint(key, 'revision', revision.slice(0, 12))

/** The file and lines a call asks for, or null when it isn't Pi's own `read`. */
export function piReadSource(
  key: string,
  { toolName, args }: { toolName: string; args?: unknown },
  folder: string | undefined,
  tools: Parameters<typeof isBuiltIn>[1]
): Known<string> | null {
  if (toolName !== READ_TOOL || !isBuiltIn(toolName, tools)) {
    return null
  }
  const file = filePrint(key, text(member(args, 'path')), folder)
  const lines = [amount(member(args, 'offset')) ?? 1, amount(member(args, 'limit')) ?? null]
  return typeof file === 'string'
    ? trajectoryFingerprint(key, 'lines', JSON.stringify([file, ...lines]))
    : file
}

/** `source` is what `piReadSource` said when the call started. */
export function piReadContent(
  key: string,
  { toolCallId, toolName, result }: { toolCallId: string; toolName: string; result?: unknown },
  source: Known<string> | null
): ReadContent | null {
  const [only, ...more] = list(member(result, 'content'))
  const shown = more.length === 0 ? text(member(only, 'text')) : undefined
  if (toolName === RECALL_TOOL) {
    const [, operation, revision] = RECALLED.exec(shown ?? '') ?? []
    return operation === undefined || revision === undefined || shown === undefined
      ? null
      : {
          kind: 'recall',
          output: outputPrint(key, operation),
          source: { unknown: 'named_by_output' },
          revision: revisionPrint(key, revision),
          characters: shown.length
        }
  }
  if (source === null) {
    return null
  }
  if (shown === undefined) {
    return { kind: 'read', output: NOT_TEXT, source, revision: NOT_TEXT, characters: NOT_TEXT }
  }
  const revision = textDigest(shown)
  return {
    kind: 'read',
    output: outputPrint(key, outputOperation(toolCallId, revision)),
    source,
    revision: revisionPrint(key, revision),
    characters: shown.length
  }
}
