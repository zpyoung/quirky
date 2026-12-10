import { getStoredRepoSshConnectionId } from '../repo-execution-host'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { Repo } from '../../shared/repo-types'
import { getEffectiveHooks, hasHooksFile, hasUnrecognizedQuirkyYamlKeys, loadHooks } from '../hooks'
import {
  getDefaultTabCommandTrustContent,
  getEffectiveSetupRunPolicy
} from '../effective-hook-config'
import { isENOENT } from '../ipc/filesystem-path-containment'
import { isFolderRepo } from '../../shared/repo-kind'
import { inspectSetupScriptImportCandidates } from '../../shared/setup-script-imports'
import { joinWorktreeRelativePath } from './runtime-relative-paths'
import { readCreateSourceSetupHooks } from '../create-source-setup-hooks'
import { archiveCommandReview } from '../archive-hook-approval'

type RuntimeRepositoryHooksCommandsDeps = {
  resolveRepo: (selector: string) => Promise<Repo>
}

export class RuntimeRepositoryHooksCommands {
  constructor(private readonly deps: RuntimeRepositoryHooksCommandsDeps) {}

  async getRepoHooks(repoSelector: string) {
    const repo = await this.deps.resolveRepo(repoSelector)
    const connectionId = getStoredRepoSshConnectionId(repo)
    // Why: an `ssh:` repo is not served here; it reports no hooks file.
    if (connectionId) {
      return {
        hasHooksFile: false,
        hooks: null,
        setupRunPolicy: getEffectiveSetupRunPolicy(repo),
        source: null
      }
    }
    const hasFile = hasHooksFile(repo.path)
    const hooks = getEffectiveHooks(repo)
    const loaded = hasFile ? loadHooks(repo.path) : null
    const sharedHooks = isFolderRepo(repo) && loaded ? { scripts: loaded.scripts } : loaded
    return {
      hasHooksFile: hasFile,
      hooks,
      setupRunPolicy: getEffectiveSetupRunPolicy(repo),
      source: hasFile ? ('quirky.yaml' as const) : hooks ? ('legacy' as const) : null,
      setupTrust: setupTrust(repo, getDefaultTabCommandTrustContent(sharedHooks)),
      archiveReview: {
        ...archiveCommandReview(hooks?.scripts.archive),
        kind: isFolderRepo(repo) ? ('folder' as const) : ('git' as const)
      }
    }
  }

  async checkRepoHooks(repoSelector: string, setupBaseRef?: string) {
    const repo = await this.deps.resolveRepo(repoSelector)
    if (getStoredRepoSshConnectionId(repo)) {
      return { status: 'error' as const, hasHooks: false, hooks: null, mayNeedUpdate: false }
    }
    if (setupBaseRef !== undefined) {
      const source = await readCreateSourceSetupHooks(repo, setupBaseRef)
      if (source) {
        return { status: 'ok' as const, ...source }
      }
    }
    const has = hasHooksFile(repo.path)
    const loaded = has ? loadHooks(repo.path) : null
    const hooks = isFolderRepo(repo) && loaded ? { scripts: loaded.scripts } : loaded
    return {
      status: 'ok' as const,
      hasHooks: has,
      hooks,
      mayNeedUpdate: has && !hooks && hasUnrecognizedQuirkyYamlKeys(repo.path)
    }
  }

  async inspectRepoSetupScriptImports(repoSelector: string) {
    const repo = await this.deps.resolveRepo(repoSelector)
    if (isFolderRepo(repo)) {
      return []
    }
    return inspectSetupScriptImportCandidates(async (relativePath) => {
      const filePath = joinWorktreeRelativePath(repo.path, relativePath)
      if (getStoredRepoSshConnectionId(repo)) {
        return null
      }
      try {
        return await readFile(filePath, 'utf-8')
      } catch (error) {
        if (!isENOENT(error)) {
          console.warn('[runtime] Failed to inspect setup script import candidate:', error)
        }
        return null
      }
    })
  }
}

function setupTrust(
  repo: Repo,
  scriptContentValue: string | undefined
): { contentHash: string; scriptContent: string } | undefined {
  const scriptContent = scriptContentValue?.trim()
  if (!scriptContent || repo.hookSettings?.commandSourcePolicy === 'local-only') {
    return undefined
  }
  return { contentHash: createHash('sha256').update(scriptContent).digest('hex'), scriptContent }
}
