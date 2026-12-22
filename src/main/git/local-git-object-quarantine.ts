import type { GitAdmissionTier } from '../../shared/rpc-contract/git-admission-tier-params'
import {
  createGitObjectQuarantine,
  inheritedObjectStore,
  pathApiForGitPath,
  type GitObjectsDirectory
} from '../../shared/git-object-quarantine'
import { readRepoCommonDirFromGit } from './worktree-list-reader'
import { offlineGitEnv } from './command-runner/git-process-env'

export type LocalGitObjectQuarantine = {
  /** `env` is a full, offline process env for `gitExecFileAsync`, quarantined when bookkeeping succeeds. */
  run: <T>(command: (env: NodeJS.ProcessEnv) => Promise<T>) => Promise<T>
}

/** `objects/` of a repo's common dir. */
export function localGitObjectsDirectory(commonDir: string): GitObjectsDirectory {
  const objects = pathApiForGitPath().join(commonDir, 'objects')
  return { hostPath: objects, gitPath: objects }
}

/** The object-store variables local Git would inherit, or undefined when they cannot be mirrored. */
export function inheritedLocalObjectStore(
  env: NodeJS.ProcessEnv = process.env
): Pick<GitObjectsDirectory, 'inheritedAlternates'> | undefined {
  return inheritedObjectStore(env)
}

/** Scratch object store for throwaway Git writes on the local host. */
export function createLocalGitObjectQuarantine(
  repoPath: string,
  options: { signal?: AbortSignal; admissionTier?: GitAdmissionTier } = {}
): LocalGitObjectQuarantine {
  const quarantine = createGitObjectQuarantine(async () => {
    const inherited = inheritedLocalObjectStore()
    if (!inherited) {
      return undefined
    }
    const commonDir = await readRepoCommonDirFromGit(repoPath, {
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.admissionTier ? { admissionTier: options.admissionTier } : {})
    })
    if (!commonDir) {
      return undefined
    }
    return { ...localGitObjectsDirectory(commonDir), ...inherited }
  })
  return {
    run: (command) =>
      // Why offline: a lazy fetch inherits the alternate store and scans its refs, and a ref to a
      // missing object makes each fetch start another.
      quarantine.run((env) =>
        command(offlineGitEnv(env ? { ...process.env, ...env } : process.env))
      )
  }
}
