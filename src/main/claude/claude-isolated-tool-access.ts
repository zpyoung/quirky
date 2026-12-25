// Claude's own tools don't run in the shell, so its sandbox doesn't hold them. This does.

import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { isPathInsideOrEqual, relativePathInsideRoot } from '../../shared/cross-platform-path'
import { READ_ONLY_CHAT_REASON } from '../native-chat/read-only-session-gate'
import { realPathOfTarget } from '../native-chat/workflows/workflow-tool-mapping'
import type { ClaudeStructuredSdkOptions } from './claude-structured-launch-resolution'

const OUTSIDE = 'This chat is isolated: it can only open files in its own workspace.'
const OUTSIDE_READ_ONLY = `${READ_ONLY_CHAT_REASON} It can only open files in its own folder.`
const CONTROLS = "This chat is isolated: it can't change the settings of Git or Claude."

/** All that a chat started to only read may use, and all that a consult peer may. */
export const CLAUDE_READ_ONLY_TOOLS: readonly string[] = ['Read', 'Grep', 'Glob']

/** Named by what may run, so a tool of a newer Claude is refused. The left-out ones open
 *  connections of their own, reach other chats or devices, or go on after this chat. */
const WORK_TOOLS: ReadonlySet<string> = new Set([
  'Agent',
  'AskUserQuestion',
  'Bash',
  'Edit',
  'EnterPlanMode',
  'ExitPlanMode',
  'Glob',
  'Grep',
  'LSP',
  'NotebookEdit',
  'Read',
  'ReportFindings',
  'Skill',
  'Task',
  'TaskCreate',
  'TaskGet',
  'TaskList',
  'TaskStop',
  'TaskUpdate',
  'TodoWrite',
  'ToolSearch',
  'Write'
])
/** Not shown to a chat that only reads. */
export const CLAUDE_TOOLS_BEYOND_READING: readonly string[] = [...WORK_TOOLS].filter(
  (tool) => !CLAUDE_READ_ONLY_TOOLS.includes(tool)
)
const READING_TOOLS: ReadonlySet<string> = new Set(['Glob', 'Grep', 'LSP', 'Read'])
/** What they name runs outside the sandbox: Git's hooks, and Claude's hooks and sandbox rules. */
const CONTROL_FILE = /(^|\/)\.git(\/|$)|^\.claude\/settings(\.local)?\.json$/i

const GLOB_CHARACTERS = /[*?[\]{}()!]/
/** Claude searches the folder above from the first of these on, also when it is part of a name. */
const EXPANDED_CHARACTERS = /[*?[\]{}\\]/

const filePaths = z.looseObject({
  file_path: z.string().optional(),
  notebook_path: z.string().optional(),
  filePath: z.string().optional(),
  path: z.string().optional()
})
const agentInput = z.looseObject({ isolation: z.undefined().optional() })
const globInput = z.looseObject({ pattern: z.string(), path: z.string().optional() })
const toolCall = z.looseObject({ tool_name: z.string(), tool_input: z.unknown(), cwd: z.string() })

export type ClaudeIsolatedRoots = {
  workspace: string
  ownFolder: string
  claudeConfigDir: string
  providerSessionId: string
  /** Held to `CLAUDE_READ_ONLY_TOOLS`, and to the workspace alone. */
  isReadOnly: boolean
}

/** As Claude reads it: trimmed, `~` for the home folder, else from the current folder. */
function absolutePath(cwd: string, path: string): string {
  return resolve(cwd, path.trim().replace(/^~(?=\/|$)/, homedir()))
}

/** The folder a glob starts in, or null when it could climb out of that folder again. `known` are
 *  folders whose own names are no pattern. */
function globRoot(cwd: string, pattern: string, known: readonly string[] = []): string | null {
  const start = known.find(
    (folder) => pattern.trim().startsWith(`${folder}/`) && !EXPANDED_CHARACTERS.test(folder)
  )
  if (start) {
    return globRoot(start, pattern.trim().slice(start.length + 1))
  }
  const segments = pattern.trim().split('/')
  const first = segments.findIndex((segment) => GLOB_CHARACTERS.test(segment))
  const fixed = first === -1 ? segments : segments.slice(0, first)
  return first !== -1 && segments.slice(first).join('/').includes('..')
    ? null
    : absolutePath(cwd, first === 0 ? '.' : fixed.join('/') || '/')
}

/** Every path a call names. Null when one can't be told. */
function namedPaths(
  { tool_name, tool_input, cwd }: z.infer<typeof toolCall>,
  workspace: string
): string[] | null {
  const input = filePaths.safeParse(tool_input ?? {}).data
  if (!input) {
    return null
  }
  const paths = [input.file_path, input.notebook_path, input.filePath, input.path]
    .filter((path) => path !== undefined)
    .map((path) => absolutePath(cwd, path))
  if (tool_name !== 'Glob') {
    return paths
  }
  const glob = globInput.safeParse(tool_input).data
  const root =
    glob && globRoot(glob.path ? absolutePath(cwd, glob.path) : cwd, glob.pattern, [workspace, cwd])
  return root ? [...paths, root] : null
}

function isOwnToolResult(roots: ClaudeIsolatedRoots, path: string): boolean {
  const projects = realPathOfTarget(join(roots.claudeConfigDir, 'projects'))
  const [, session, kind] = relativePathInsideRoot(projects, path)?.split('/') ?? []
  return session === roots.providerSessionId && kind === 'tool-results'
}

/** Why an isolated Claude may not make this call, or null when its permission mode decides. */
function isolatedCallRefusal(roots: ClaudeIsolatedRoots, call: unknown): string | null {
  const { isReadOnly } = roots
  const outside = isReadOnly ? OUTSIDE_READ_ONLY : OUTSIDE
  const parsed = toolCall.safeParse(call).data
  if (!parsed) {
    return outside
  }
  const { tool_name: tool, tool_input: input, cwd } = parsed
  if (isReadOnly && !CLAUDE_READ_ONLY_TOOLS.includes(tool)) {
    return READ_ONLY_CHAT_REASON
  }
  // An agent with an `isolation` works in the cloud or in a worktree elsewhere.
  const isAgentElsewhere =
    (tool === 'Agent' || tool === 'Task') && !agentInput.safeParse(input).success
  if (!WORK_TOOLS.has(tool) || isAgentElsewhere) {
    return `This chat is isolated: it can't use ${isAgentElsewhere ? 'an agent elsewhere' : tool}.`
  }
  const paths = namedPaths(parsed, roots.workspace)
  if (!paths) {
    return outside
  }
  try {
    const workspace = realPathOfTarget(roots.workspace)
    const ownFolder = realPathOfTarget(roots.ownFolder)
    // A search that names no folder runs in the current one.
    for (const path of (isReadOnly ? [cwd, ...paths] : paths).map(realPathOfTarget)) {
      const inWorkspace = relativePathInsideRoot(workspace, path)
      if (
        inWorkspace === null &&
        (isReadOnly || (!isPathInsideOrEqual(ownFolder, path) && !isOwnToolResult(roots, path)))
      ) {
        return outside
      }
      if (inWorkspace && !READING_TOOLS.has(tool) && CONTROL_FILE.test(inWorkspace)) {
        return CONTROLS
      }
    }
    return null
  } catch {
    return outside
  }
}

/** Why a chat that only reads may not make a call that Claude asks about, or null when it may. */
export type ClaudeReadOnlyCallRefusal = (tool: string, input: unknown) => string | null

export function claudeReadOnlyCallRefusal(roots: ClaudeIsolatedRoots): ClaudeReadOnlyCallRefusal {
  return (tool, input) =>
    isolatedCallRefusal(roots, { tool_name: tool, tool_input: input, cwd: roots.workspace })
}

/** Asked before every tool call, whatever the permission mode allows. */
export function claudeIsolatedToolHooks(
  roots: ClaudeIsolatedRoots
): NonNullable<ClaudeStructuredSdkOptions['hooks']> {
  return {
    PreToolUse: [
      {
        hooks: [
          async (call) => {
            const refusal = isolatedCallRefusal(roots, call)
            return refusal
              ? {
                  hookSpecificOutput: {
                    hookEventName: 'PreToolUse',
                    permissionDecision: 'deny',
                    permissionDecisionReason: refusal
                  }
                }
              : {}
          }
        ]
      }
    ]
  }
}
