import { getStoredRepoSshConnectionId } from '../repo-execution-host'
import { FOLDER_ARCHIVE_REVIEW_VERSION } from '../../shared/rpc-contract/folder-archive-review'
import { isRepoOnCatalogHost } from '../../shared/execution-host'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { Repo } from '../../shared/repo-types'
import { getEffectiveHooks, hasHooksFile, loadHooks } from '../hooks'
import { inspectWorkspaceHooks } from '../workspace-hook-inspection'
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
import { withRememberedAutomationSetupHash } from '../setup-hook-approval'
import type { PersistedTrustedQuirkyHooks } from '../../shared/quirky-yaml-hook-types'

type RuntimeRepositoryHooksCommandsDeps = {
  resolveRepo: (selector: string) => Promise<Repo>
  getTrustedHooks?: () => PersistedTrustedQuirkyHooks | undefined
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
    const folder = isFolderRepo(repo)
    const sharedHooks = folder && loaded ? { scripts: loaded.scripts } : loaded
    return {
      hasHooksFile: hasFile,
      hooks,
      setupRunPolicy: getEffectiveSetupRunPolicy(repo),
      source: hasFile ? ('quirky.yaml' as const) : hooks ? ('legacy' as const) : null,
      setupTrust: setupTrust(repo, getDefaultTabCommandTrustContent(sharedHooks)),
      archiveReview: {
        ...archiveCommandReview(hooks?.scripts.archive),
        ...(folder
          ? {
              kind: 'folder' as const,
              cwd: repo.path,
              returnsRemovalReceipt: true as const,
              ...(isRepoOnCatalogHost(repo)
                ? {
                    folderArchiveReviewVersion: FOLDER_ARCHIVE_REVIEW_VERSION,
                    registeredAt: repo.addedAt
                  }
                : {})
            }
          : { kind: 'git' as const })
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
        return withRememberedAutomationSetupHash(
          { status: 'ok' as const, ...source },
          repo,
          this.deps.getTrustedHooks?.()
        )
      }
    }
    const inspected = await inspectWorkspaceHooks(repo.path)
    const result =
      isFolderRepo(repo) && inspected.hooks
        ? { ...inspected, hooks: { scripts: inspected.hooks.scripts } }
        : inspected
    return setupBaseRef !== undefined && result.status === 'ok'
      ? withRememberedAutomationSetupHash(result, repo, this.deps.getTrustedHooks?.())
      : result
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
