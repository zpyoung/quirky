import type { MountAdapter } from '../recording-scenario'
import type { operationModuleLoader } from '../operation-module-loader'
import { recordedCells, recordedOutcome, recordedResults } from '../recorded-sender'

const REPO = 'repo-1'
const REPO_SELECTOR = `id:${REPO}`

/** Workspace-creation senders that take a client, so no React host is needed. */
export function taskWorkspaceSenderMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'tasks.worktree-create-retry': ({ client }) => {
      const create = modules.load<typeof import('../../../tasks/worktree-create-retry')>(
        'mobile/src/tasks/worktree-create-retry.ts'
      ).createWorktreeWithNameRetry
      let minted = 0
      return recordedOutcome('outcome', 'uncreated', (args) =>
        create({
          client,
          baseName: String(args.name ?? 'kestrel'),
          buildParams: (candidate: string) => ({ repo: REPO_SELECTOR, name: candidate }),
          // A resolved probe, because the create path awaits it before the first send.
          worktreeCreateIdempotency: Promise.resolve(
            args.idempotency === false ? false : { dedupeTtlMs: 60_000 }
          ),
          // `replay: false` keeps the recorded method `agent.launch`.
          ...(args.agentLaunch === true
            ? { agentLaunch: { agent: 'codex' as const, supported: { replay: false } } }
            : {}),
          ...(args.maxAttempts === undefined ? {} : { maxAttempts: Number(args.maxAttempts) }),
          mintMutationId: () => `mutation-${++minted}`
        })
      )
    },
    'tasks.worktree-capabilities': ({ client }) => {
      const read = modules.load<typeof import('../../../tasks/worktree-create-capability')>(
        'mobile/src/tasks/worktree-create-capability.ts'
      ).readNewWorktreeRuntimeCapabilities
      return recordedOutcome('capabilities', 'unprobed', () => read(client))
    },
    'tasks.composer-hosted-base': ({ client }) => {
      const resolve = modules.load<typeof import('../../../tasks/composer-source-base-resolve')>(
        'mobile/src/tasks/composer-source-base-resolve.ts'
      )
      return recordedCells({ prBase: 'unresolved', mrBase: 'unresolved' }, (keep, name) =>
        name === 'mr-base'
          ? keep(
              'mrBase',
              resolve.resolveComposerMrBase({
                client,
                repoId: REPO,
                mrIid: 7,
                sourceBranch: 'feature'
              })
            )
          : keep(
              'prBase',
              resolve.resolveComposerPrBase({
                client,
                repoId: REPO,
                prNumber: 12,
                headRefName: 'feature'
              })
            )
      )
    },
    'tasks.setup-hook-trust': ({ client }) => {
      const persist = modules.load<typeof import('../../../tasks/setup-hook-trust')>(
        'mobile/src/tasks/setup-hook-trust.ts'
      ).persistSetupHookTrustApproval
      return recordedOutcome('trust', 'unapproved', (args) =>
        persist({
          client,
          trust: {},
          repoId: REPO,
          contentHash: 'hash-1',
          alwaysTrust: args.always === true
        })
      )
    },
    'tasks.smart-source-search': ({ client }) => {
      const search = modules.load<typeof import('../../../tasks/smart-source-search-requests')>(
        'mobile/src/tasks/smart-source-search-requests.ts'
      )
      return recordedResults((args, name) => {
        const query = String(args.query ?? 'bug')
        const request =
          name === 'gitlab'
            ? search.searchGitLabItems(client, REPO, query, 'opened')
            : name === 'linear'
              ? search.searchLinearIssues(
                  client,
                  query,
                  args.workspace === null ? null : String(args.workspace ?? 'linear-workspace')
                )
              : name === 'branches'
                ? search.searchBranches(client, REPO, query)
                : search.searchGitHubItems(client, REPO, query)
        return request
      })
    },
    'tasks.paste-lookup': ({ client }) => {
      const paste = modules.load<typeof import('../../../tasks/smart-source-paste-intent')>(
        'mobile/src/tasks/smart-source-paste-intent.ts'
      )
      const slugCache = new Map<string, { owner: string; repo: string; host?: string } | null>()
      const repos = [
        { id: REPO, displayName: 'Repo', slug: null },
        { id: 'repo-2', displayName: 'Other', slug: null }
      ]
      const results: Record<string, unknown> = {}
      return {
        action(name) {
          const request =
            name === 'by-number'
              ? paste.lookupGitHubItemByNumber(client, REPO, 12)
              : name === 'by-slug'
                ? paste.lookupGitHubItemByOwnerRepo(
                    client,
                    REPO,
                    { owner: 'owner', repo: 'repo' },
                    12,
                    'issue'
                  )
                : name === 'gitlab-path'
                  ? paste.lookupGitLabItemByPath(client, REPO, {
                      slug: { host: 'gitlab.com', path: 'group/project' },
                      number: 7,
                      type: 'issue'
                    })
                  : paste.findRepoMatchingSlugForPaste(
                      client,
                      repos,
                      { owner: 'owner', repo: 'repo' },
                      slugCache
                    )
          return request.then((value: unknown) => {
            results[name] = value
            return value
          })
        },
        state: () => ({ ...results, cache: [...slugCache] }),
        dispose: () => {}
      }
    }
  }
}
