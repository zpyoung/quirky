// Claude's file tools don't run in the shell, so its sandbox doesn't hold them. This does.

import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { isPathInsideOrEqual, relativePathInsideRoot } from '../../shared/cross-platform-path'
import { realPathOfTarget } from '../native-chat/workflows/workflow-tool-mapping'
import type { ClaudeStructuredSdkOptions } from './claude-structured-launch-resolution'

const OUTSIDE = 'This chat is isolated: it can only open files in its own workspace.'
const GLOB_CHARACTERS = /[*?[\]{}()!]/

const filePaths = z.looseObject({
  file_path: z.string().optional(),
  notebook_path: z.string().optional(),
  filePath: z.string().optional(),
  path: z.string().optional()
})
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

export function mayIsolatedClaudeOpen(roots: ClaudeIsolatedRoots, call: unknown): boolean {
  const parsed = toolCall.safeParse(call).data
  const paths = parsed && namedPaths(parsed)
  if (!paths) {
    return false
  }
  try {
    return paths
      .map(realPathOfTarget)
      .every(
        (path) =>
          [roots.workspace, roots.ownFolder].some((root) =>
            isPathInsideOrEqual(realPathOfTarget(root), path)
          ) || isOwnToolResult(roots, path)
      )
  } catch {
    return false
  }
}

/** Asked before every tool call, whatever the permission mode allows. */
export function claudeIsolatedFileHooks(
  roots: ClaudeIsolatedRoots
): NonNullable<ClaudeStructuredSdkOptions['hooks']> {
  return {
    PreToolUse: [
      {
        hooks: [
          async (call) =>
            mayIsolatedClaudeOpen(roots, call)
              ? {}
              : {
                  hookSpecificOutput: {
                    hookEventName: 'PreToolUse',
                    permissionDecision: 'deny',
                    permissionDecisionReason: OUTSIDE
                  }
                }
        ]
      }
    ]
  }
}
