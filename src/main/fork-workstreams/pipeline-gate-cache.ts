import type { GateCacheEntry } from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { PipelineRun } from '../../shared/fork-workstreams/workstream-pipeline-types'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { isClean } from './scoped-worker-git'

export function gateCacheKey(treeHash: string, command: string): string {
  return `${treeHash}\u0000${command}`
}

/** A cached pass for this exact tree and command, or null; failed entries are never reusable. */
export function lookupCache(
  run: Pick<PipelineRun, 'gateCache'>,
  treeHash: string,
  command: string
): GateCacheEntry | null {
  const entry = run.gateCache?.[gateCacheKey(treeHash, command)]
  return entry?.status === 'passed' ? entry : null
}

export function recordCacheEntry(
  cache: Record<string, GateCacheEntry> | undefined,
  treeHash: string,
  command: string,
  entry: GateCacheEntry
): Record<string, GateCacheEntry> {
  return { ...cache, [gateCacheKey(treeHash, command)]: entry }
}

/** HEAD's tree hash when the working tree has no uncommitted changes, else null. */
export async function cleanTreeHash(repoPath: string): Promise<string | null> {
  try {
    if (!(await isClean(repoPath))) {
      return null
    }
    const { stdout } = await gitExecFileAsync(['rev-parse', 'HEAD^{tree}'], { cwd: repoPath })
    return stdout.trim() || null
  } catch {
    return null
  }
}
