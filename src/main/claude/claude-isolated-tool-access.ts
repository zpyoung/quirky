// Claude's own tools don't run in the shell, so its sandbox doesn't hold them. This does.

import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { isPathInsideOrEqual, relativePathInsideRoot } from '../../shared/cross-platform-path'
import { realPathOfTarget } from '../native-chat/workflows/workflow-tool-mapping'
import type { ClaudeStructuredSdkOptions } from './claude-structured-launch-resolution'

const OUTSIDE = 'This chat is isolated: it can only open files in its own workspace.'
const CONTROLS = "This chat is isolated: it can't change the settings of Git or Claude."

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
const READING_TOOLS: ReadonlySet<string> = new Set(['Glob', 'Grep', 'LSP', 'Read'])
/** What they name runs outside the sandbox: Git's hooks, and Claude's hooks and sandbox rules. */
const CONTROL_FILE = /(^|\/)\.git(\/|$)|^\.claude\/settings(\.local)?\.json$/i

const GLOB_CHARACTERS = /[*?[\]{}()!]/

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
}

/** As Claude reads it: trimmed, `~` for the home folder, else from the current folder. */
function absolutePath(cwd: string, path: string): string {
  return resolve(cwd, path.trim().replace(/^~(?=\/|$)/, homedir()))
}

/** The folder a glob starts in, or null when it could climb out of that folder again. */
function globRoot(cwd: string, pattern: string): string | null {
  const segments = pattern.trim().split('/')
  const first = segments.findIndex((segment) => GLOB_CHARACTERS.test(segment))
  const fixed = first === -1 ? segments : segments.slice(0, first)
  return first !== -1 && segments.slice(first).join('/').includes('..')
    ? null
    : absolutePath(cwd, first === 0 ? '.' : fixed.join('/') || '/')
}

/** Every path a call names. Null when one can't be told. */
function namedPaths({ tool_name, tool_input, cwd }: z.infer<typeof toolCall>): string[] | null {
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
  const root = glob && globRoot(glob.path ? absolutePath(cwd, glob.path) : cwd, glob.pattern)
  return root ? [...paths, root] : null
}

function isOwnToolResult(roots: ClaudeIsolatedRoots, path: string): boolean {
  const projects = realPathOfTarget(join(roots.claudeConfigDir, 'projects'))
  const [, session, kind] = relativePathInsideRoot(projects, path)?.split('/') ?? []
  return session === roots.providerSessionId && kind === 'tool-results'
}

/** Why an isolated Claude may not make this call, or null when its permission mode decides. */
function isolatedCallRefusal(roots: ClaudeIsolatedRoots, call: unknown): string | null {
  const parsed = toolCall.safeParse(call).data
  if (!parsed) {
    return OUTSIDE
  }
  const { tool_name: tool, tool_input: input } = parsed
  // An agent with an `isolation` works in the cloud or in a worktree elsewhere.
  const isAgentElsewhere =
    (tool === 'Agent' || tool === 'Task') && !agentInput.safeParse(input).success
  if (!WORK_TOOLS.has(tool) || isAgentElsewhere) {
    return `This chat is isolated: it can't use ${isAgentElsewhere ? 'an agent elsewhere' : tool}.`
  }
  const paths = namedPaths(parsed)
  if (!paths) {
    return OUTSIDE
  }
  try {
    const workspace = realPathOfTarget(roots.workspace)
    const ownFolder = realPathOfTarget(roots.ownFolder)
    for (const path of paths.map(realPathOfTarget)) {
      const inWorkspace = relativePathInsideRoot(workspace, path)
      if (
        inWorkspace === null &&
        !isPathInsideOrEqual(ownFolder, path) &&
        !isOwnToolResult(roots, path)
      ) {
        return OUTSIDE
      }
      if (inWorkspace && !READING_TOOLS.has(tool) && CONTROL_FILE.test(inWorkspace)) {
        return CONTROLS
      }
    }
    return null
  } catch {
    return OUTSIDE
  }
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
