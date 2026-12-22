import { getStoredRepoSshConnectionId } from '../repo-execution-host'
import type { Repo } from '../../shared/repo-types'
import type { RuntimeRepoSelector } from './runtime-repo-selector'
import { readIssueCommandWithTrust, writeIssueCommand } from '../issue-command-file'
import { isFolderRepo } from '../../shared/repo-kind'
import { joinWorktreeRelativePath } from './runtime-relative-paths'
import type { RuntimeStore } from './runtime-store-contract'

type RuntimeRepositoryIssueCommandDeps = {
  resolveRepo: (selector: RuntimeRepoSelector) => Promise<Repo>
  getStore?: () => RuntimeStore | null
}

export class RuntimeRepositoryIssueCommand {
  constructor(private readonly deps: RuntimeRepositoryIssueCommandDeps) {}

  async read(repoSelector: RuntimeRepoSelector) {
    const repo = await this.deps.resolveRepo(repoSelector)
    if (isFolderRepo(repo)) {
      return {
        status: 'ok' as const,
        localContent: null,
        sharedContent: null,
        effectiveContent: null,
        localFilePath: '',
        source: 'none' as const
      }
    }
    const connectionId = getStoredRepoSshConnectionId(repo)
    if (!connectionId) {
      return readIssueCommandWithTrust(repo.path)
    }
    // Why: this process serves no SSH filesystem, and callers must not read this as "no command".
    return {
      status: 'error' as const,
      localContent: null,
      sharedContent: null,
      effectiveContent: null,
      localFilePath: joinWorktreeRelativePath(repo.path, '.quirky/issue-command'),
      source: 'none' as const
    }
  }

  /** Save a private override on its execution host; blank content restores the shared command. */
  async write(repoSelector: RuntimeRepoSelector, content: string): Promise<{ ok: true }> {
    const repo = await this.deps.resolveRepo(repoSelector)
    if (isFolderRepo(repo)) {
      return { ok: true }
    }
    if (getStoredRepoSshConnectionId(repo)) {
      throw new Error('Remote filesystem unavailable. Reconnect the SSH target before retrying.')
    }
    await writeIssueCommand(repo.path, content)
    return { ok: true }
  }
}
