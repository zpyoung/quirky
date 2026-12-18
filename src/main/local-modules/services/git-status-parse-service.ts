import { z } from 'zod'
import { StatusPorcelainParser } from '../../../shared/git-status-porcelain-parser'
import { localModuleServiceDescriptor } from '../../../shared/local-modules/services'
import { sharedWorkerRouter } from '../worker-router'
import type { ServiceDefinition } from '../service-router'

const MAX_STATUS_TEXT_CHARACTERS = 64 * 1024 * 1024

const EntrySchema = z.object({
  path: z.string(),
  status: z.enum(['modified', 'added', 'deleted', 'renamed', 'untracked', 'copied']),
  area: z.enum(['staged', 'unstaged', 'untracked']),
  oldPath: z.string().optional(),
  submodule: z
    .object({
      commitChanged: z.boolean(),
      trackedChanges: z.boolean(),
      untrackedChanges: z.boolean()
    })
    .optional()
})

const GitStatusParseInputSchema = z.object({
  text: z.string().max(MAX_STATUS_TEXT_CHARACTERS),
  limit: z.int().nonnegative()
})

const GitStatusParseResultSchema = z.object({
  entries: z.array(EntrySchema),
  ignoredPaths: z.array(z.string()),
  unmergedLines: z.array(z.string()),
  statusRecords: z.array(
    z.discriminatedUnion('type', [
      z.object({ type: z.literal('entry'), entry: EntrySchema }),
      z.object({ type: z.literal('unmerged'), line: z.string() })
    ])
  ),
  branch: z.object({
    head: z.string().optional(),
    branch: z.string().optional(),
    upstreamName: z.string().optional(),
    upstreamAheadBehind: z.object({ ahead: z.number(), behind: z.number() }).optional()
  }),
  statusLength: z.int().nonnegative(),
  stoppedEarly: z.boolean()
})

export type GitStatusParseInput = z.infer<typeof GitStatusParseInputSchema>
export type GitStatusParseResult = z.infer<typeof GitStatusParseResultSchema>

/** Parses a complete porcelain v2 listing with the shared parser. `limit` 0 disables the entry cap. */
export function parseGitStatusInstalled({
  text,
  limit
}: GitStatusParseInput): GitStatusParseResult {
  const parser = new StatusPorcelainParser()
  const stoppedEarly = parser.update(text, limit)
  if (!stoppedEarly) {
    parser.finish()
  }
  return {
    entries: parser.entries,
    ignoredPaths: parser.ignoredPaths,
    unmergedLines: parser.unmergedLines,
    statusRecords: parser.statusRecords,
    branch: parser.branch,
    statusLength: parser.statusLength,
    stoppedEarly
  }
}

export const gitStatusParseService: ServiceDefinition<GitStatusParseInput, GitStatusParseResult> = {
  descriptor: localModuleServiceDescriptor('git.status.parse.v1'),
  input: GitStatusParseInputSchema,
  output: GitStatusParseResultSchema,
  outputLabel: 'git status parse result',
  installed: parseGitStatusInstalled
}

/** Whether a local worker generation, rather than the installed parser, serves status parsing. */
export function isGitStatusParseRouted(): boolean {
  return sharedWorkerRouter().hasActiveService(gitStatusParseService)
}

/**
 * Parses on the active worker and falls back once to the installed parser if it fails.
 * The router itself reports the worker failure; the request is never replayed on a worker.
 */
export async function parseGitStatusRouted(
  input: GitStatusParseInput
): Promise<GitStatusParseResult> {
  try {
    return await routeGitStatusParse(input)
  } catch {
    return parseGitStatusInstalled(input)
  }
}

/** Parses porcelain v2 output on the active local worker, or the installed parser when none is staged. */
export function routeGitStatusParse(
  input: GitStatusParseInput
): GitStatusParseResult | Promise<GitStatusParseResult> {
  return sharedWorkerRouter().route(gitStatusParseService, input)
}
