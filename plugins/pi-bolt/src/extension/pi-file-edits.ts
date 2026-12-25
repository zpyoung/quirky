// Which file a finished call changed. Only Pi's own `edit` and `write` prove one: their result names
// it. What a command or another extension's tool changes isn't seen.

import type { Known, TrajectoryBody } from '@quirky/plugin-sdk/trajectory'
import { trajectoryFileFingerprint } from '@quirky/plugin-sdk/trajectory-fingerprint'
import { list, member, text } from './pi-event-values'

type Edit = Extract<TrajectoryBody, { type: 'edit' }>
type EditTool = 'edit' | 'write'

const DONE: Record<EditTool, RegExp> = {
  edit: /^Successfully replaced \d+ block\(s\) in ([^\n]+)\.$/,
  write: /^Successfully wrote to ([^\n]+)$/
}
/** Paths Pi reads another way than the file system does. */
const REWRITTEN_PATH = /^(?:~|file:)|[^\S ]/
const NOT_REPORTED = { unknown: 'not_reported' } as const

const isEditTool = (name: string): name is EditTool => Object.hasOwn(DONE, name)

/** The file a path names, or unknown for one that Pi reads in a way of its own. */
export function filePrint(
  key: string,
  given: string | undefined,
  folder: string | undefined
): Known<string> {
  const path = given?.replace(/^@/, '')
  return path && folder && !REWRITTEN_PATH.test(path)
    ? trajectoryFileFingerprint(key, folder, path)
    : NOT_REPORTED
}

function patchLines(patch: string): { added: number; removed: number } {
  const [, ...hunks] = patch.split('\n@@ ')
  const lines = hunks.flatMap((hunk) => hunk.split('\n').slice(1))
  const starting = (sign: string) => lines.filter((line) => line.startsWith(sign)).length
  return { added: starting('+'), removed: starting('-') }
}

type RegisteredTool = { name: string; sourceInfo: { source: string } }

/** Whether a tool is Pi's own, and not another extension's of the same name. */
export const isBuiltIn = (toolName: string, tools: readonly RegisteredTool[]): boolean =>
  tools.some(({ name, sourceInfo }) => name === toolName && sourceInfo.source === 'builtin')

/** Null for a call of any other tool, a user's own `edit` or `write` included. */
export function piFileEdit(
  key: string,
  { toolName, result }: { toolName: string; result?: unknown },
  folder: string | undefined,
  tools: readonly RegisteredTool[]
): Edit | null {
  if (!isEditTool(toolName) || !isBuiltIn(toolName, tools)) {
    return null
  }
  const said = text(member(list(member(result, 'content'))[0], 'text')) ?? ''
  const file = filePrint(key, DONE[toolName].exec(said)?.[1], folder)
  const patch = toolName === 'edit' ? text(member(member(result, 'details'), 'patch')) : undefined
  const { added, removed } = patchLines(patch ?? '')
  // `edit` only changes a file that is there. `write` never says whether it made a new one.
  return added + removed > 0
    ? { type: 'edit', file, change: 'modified', addedLines: added, removedLines: removed }
    : {
        type: 'edit',
        file,
        change: { unknown: toolName === 'write' ? 'new_or_modified' : 'not_reported' },
        addedLines: NOT_REPORTED,
        removedLines: NOT_REPORTED
      }
}
