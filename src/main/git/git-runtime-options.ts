import type { GitAdmissionTier } from './command-runner/git-exec-options'
import type { GitDiffLegacyEncoding } from '../../shared/git-diff-legacy-encoding'

export type GitRuntimeOptions = {
  signal?: AbortSignal
  admissionTier?: GitAdmissionTier
  legacyDiffEncoding?: GitDiffLegacyEncoding
}

export function gitOptionsForWorktree(
  cwd: string,
  options: GitRuntimeOptions = {}
): { cwd: string; signal?: AbortSignal; admissionTier?: GitAdmissionTier } {
  return {
    cwd,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.admissionTier ? { admissionTier: options.admissionTier } : {})
  }
}
