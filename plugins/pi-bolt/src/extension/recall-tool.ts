import {
  HarnessBridgeError,
  type HarnessModule,
  type HarnessTool,
  type HarnessToolResult,
  type RecalledOutput
} from '@quirky/plugin-sdk/harness-bridge'
import { pathInWorkspace, RECALL_TOOL } from './output-shortening'
import { amount, matching, member, text } from './pi-event-values'

type Bridge = Parameters<HarnessModule<'shorter-output'>['start']>[0]
type Named = Extract<RecalledOutput, { state: 'expired' }>

const REQUEST_TIMEOUT_MS = 5_000

const answer = (shown: string, state: string, isError = false): HarnessToolResult => ({
  text: shown,
  details: { state },
  isError
})

const nameOf = ({ operation, tool, path, revision }: Omit<Named, 'state'>): string =>
  `operation ${operation}, ${tool === 'read' ? `a read of ${path}` : 'a command’s output'}, revision ${revision.slice(0, 12)}`

function described(found: RecalledOutput): HarnessToolResult {
  if (found.state === 'unknown') {
    return answer(
      `This chat has no kept output like that. Call ${RECALL_TOOL} without arguments to list what it has.`,
      found.state,
      true
    )
  }
  if (found.state === 'expired') {
    return answer(
      `Expired: ${nameOf(found)}. Quirky no longer has its text, and nothing else is shown in its place. Run the command or read the file again if you need it.`,
      found.state,
      true
    )
  }
  if (found.state === 'list') {
    const lines = found.outputs.map(
      ({ lines: size, expired, superseded, ...output }) =>
        `- ${nameOf(output)}, ${size} lines${expired ? ', expired' : ''}${superseded ? ', superseded by a later read' : ''}`
    )
    return answer(
      lines.length > 0
        ? `Kept outputs, newest first:\n${lines.join('\n')}`
        : 'Nothing is kept yet.',
      found.state
    )
  }
  const { from, to, lines, supersededBy } = found
  const age = supersededBy
    ? ` Superseded: a later read of this file showed revision ${supersededBy.slice(0, 12)}.`
    : ''
  if (to < from) {
    return answer(`${nameOf(found)} has only ${lines} lines.${age}`, found.state, true)
  }
  const more = to < lines ? `\n[${lines - to} more lines. Ask again with from ${to + 1}.]` : ''
  return answer(
    `Lines ${from}-${to} of ${lines} from ${nameOf(found)}.${age}\n\n${found.text}${more}`,
    found.state
  )
}

/** Reads one original back. Quirky answers only for the chat and workspace that kept it. */
export function recallTool(bridge: Bridge, workspace: () => string): HarnessTool {
  return {
    name: RECALL_TOOL,
    label: 'Recall output',
    description:
      'Reads back tool output that was shortened or left out of this conversation: by operation, or by path and optionally revision, and only the lines you ask for. Without arguments it lists what is kept.',
    promptSnippet: 'Read back shortened or left-out tool output',
    promptGuidelines: [
      `Use ${RECALL_TOOL} for lines a shortened output leaves out, instead of running the command again.`
    ],
    parameters: {
      type: 'object',
      properties: {
        operation: { type: 'string', description: 'The operation a shortened output names' },
        path: { type: 'string', description: 'The file a left-out read showed' },
        revision: {
          type: 'string',
          description: 'The revision of that file; default the newest kept'
        },
        from: { type: 'integer', minimum: 1, description: 'First line' },
        to: { type: 'integer', minimum: 1, description: 'Last line' }
      }
    },
    onNameTaken: () =>
      bridge.showStatus(`Shorter output is off: another tool here is already named ${RECALL_TOOL}`),
    execute: async (params, { signal }) => {
      const operation = text(member(params, 'operation'))
      const path = text(member(params, 'path'))
      const revision = text(member(params, 'revision'))
      const isReference =
        (operation === undefined || matching(operation, /^[a-f0-9]{16}$/)) &&
        (revision === undefined || matching(revision, /^[a-f0-9]{8,64}$/))
      if (!isReference || path === '') {
        return described({ state: 'unknown' })
      }
      try {
        return described(
          await bridge.request(
            'recall',
            {
              operation,
              path: path && pathInWorkspace(path, workspace()),
              revision,
              from: amount(member(params, 'from')),
              to: amount(member(params, 'to'))
            },
            { timeoutMs: REQUEST_TIMEOUT_MS, signal }
          )
        )
      } catch (error) {
        signal?.throwIfAborted()
        const code = error instanceof HarnessBridgeError ? error.code : 'failed'
        return answer(
          `Quirky could not be asked for it (${code}). Run the command or read the file again if you need it.`,
          'unreachable',
          true
        )
      }
    }
  }
}
