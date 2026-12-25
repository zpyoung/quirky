import type { MountAdapter } from '../recording-scenario'
import type { operationModuleLoader } from '../operation-module-loader'
import { actionTable } from '../action-table'
import { recordedResults } from '../recorded-sender'

const WORKTREE = 'repo-9::/w'
const PR_NUMBER = 12
const FORK_REPO = { owner: 'fork-owner', repo: 'fork-repo', host: 'github.enterprise.test' }
const forkRepo = (args: Record<string, unknown>) => (args.fork === true ? FORK_REPO : null)

/** The PR sidebar's `github.*` senders. `fork` picks the arm that forwards a `prRepo` slug. */
export function githubPrMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'session.pr-reads': ({ client }) => {
      const reads = modules.load<typeof import('../../../session/github-pr-rpc')>(
        'mobile/src/session/github-pr-rpc.ts'
      )
      const send = actionTable<Promise<unknown>>('pr read action', {
        'repo-slug': () => reads.fetchGithubRepoSlug(client, WORKTREE),
        'hosted-review': () =>
          reads.fetchHostedReviewForBranch(client, WORKTREE, {
            branch: 'feature',
            linkedGitHubPR: PR_NUMBER
          }),
        'pr-for-branch': () => reads.fetchPRForBranch(client, WORKTREE, { branch: 'feature' }),
        'work-item': () => reads.fetchWorkItemDetails(client, WORKTREE, { prNumber: PR_NUMBER }),
        checks: (args) =>
          reads.fetchPRChecks(client, WORKTREE, {
            prNumber: PR_NUMBER,
            headSha: args.headSha === null ? null : 'head-sha-1',
            prRepo: forkRepo(args)
          }),
        'check-details': (args) =>
          reads.fetchPRCheckDetails(client, WORKTREE, {
            checkRunId: 7,
            checkName: 'build',
            url: null,
            prRepo: forkRepo(args)
          }),
        assignable: () => reads.fetchAssignableUsers(client, WORKTREE)
      })
      return recordedResults((args, name) => send(name, args))
    },
    'session.pr-mutations': ({ client }) => {
      const mutations = modules.load<typeof import('../../../session/github-pr-mutations')>(
        'mobile/src/session/github-pr-mutations.ts'
      )
      const slug = { owner: 'owner', repo: 'repo', commentId: 55 }
      const send = actionTable<Promise<unknown>>('pr mutation action', {
        merge: (args) =>
          mutations.fetchMergePR(client, WORKTREE, {
            prNumber: PR_NUMBER,
            method: 'squash',
            prRepo: forkRepo(args)
          }),
        'auto-merge': (args) =>
          mutations.fetchSetPRAutoMerge(client, WORKTREE, {
            prNumber: PR_NUMBER,
            enabled: true,
            prRepo: forkRepo(args)
          }),
        close: (args) =>
          mutations.fetchUpdatePRState(client, WORKTREE, {
            prNumber: PR_NUMBER,
            state: 'closed',
            prRepo: forkRepo(args)
          }),
        'request-reviewers': (args) =>
          mutations.fetchRequestPRReviewers(client, WORKTREE, {
            prNumber: PR_NUMBER,
            reviewers: ['octocat'],
            prRepo: forkRepo(args)
          }),
        'remove-reviewers': (args) =>
          mutations.fetchRemovePRReviewers(client, WORKTREE, {
            prNumber: PR_NUMBER,
            reviewers: ['octocat'],
            prRepo: forkRepo(args)
          }),
        'rerun-checks': (args) =>
          mutations.fetchRerunPRChecks(client, WORKTREE, {
            prNumber: PR_NUMBER,
            headSha: 'head-sha-1',
            failedOnly: true,
            prRepo: forkRepo(args)
          }),
        reply: (args) =>
          mutations.fetchAddPRReviewCommentReply(client, WORKTREE, {
            prNumber: PR_NUMBER,
            commentId: 55,
            body: 'recorded reply',
            threadId: 'thread-1',
            path: 'src/app.ts',
            line: 3,
            prRepo: forkRepo(args)
          }),
        'root-comment': (args) =>
          mutations.fetchAddIssueComment(client, WORKTREE, {
            prNumber: PR_NUMBER,
            body: 'recorded comment',
            prRepo: forkRepo(args)
          }),
        'resolve-thread': (args) =>
          mutations.fetchResolveReviewThread(client, WORKTREE, {
            threadId: 'thread-1',
            resolve: true,
            prRepo: forkRepo(args)
          }),
        'edit-comment': () =>
          mutations.fetchUpdateIssueComment(client, WORKTREE, { ...slug, body: 'edited' }),
        'delete-comment': () => mutations.fetchDeleteIssueComment(client, WORKTREE, slug),
        title: (args) =>
          mutations.fetchUpdatePRTitle(client, WORKTREE, {
            prNumber: PR_NUMBER,
            title: 'Recorded title',
            prRepo: forkRepo(args)
          })
      })
      return recordedResults((args, name) => send(name, args))
    },
    'session.pr-triage-launch': ({ client }) => {
      const launch = modules.load<typeof import('../../../session/pr-ai-triage-launch')>(
        'mobile/src/session/pr-ai-triage-launch.ts'
      ).launchAgentWithPrompt
      let launched: unknown = 'unlaunched'
      return {
        action: (_name, args) =>
          launch({
            client,
            // A host older than the launch capabilities advertises neither.
            hostCapabilities:
              args.legacyHost === true
                ? []
                : ['agent.launch.v2', 'agent.launch.replay.v1', 'agent.launch.replay-required.v1'],
            worktreeId: WORKTREE,
            actionId: 'fixChecks',
            prompt: String(args.prompt ?? 'Fix the failing checks'),
            launchSource: 'task_page'
          }).then((result) => {
            launched = result
          }),
        state: () => ({ launched }),
        dispose: () => {}
      }
    },
    'session.pr-branch-context': ({ client }) => {
      const context = modules.load<typeof import('../../../session/use-mobile-pr-branch-context')>(
        'mobile/src/session/use-mobile-pr-branch-context.ts'
      )
      let repoContext: unknown = 'unread'
      let identity: unknown = 'unread'
      return {
        action: actionTable('pr branch context action', {
          'repo-context': () =>
            context.loadMobilePrRepoContext(client, WORKTREE).then((value) => {
              repoContext = value
              return value
            }),
          identity: () =>
            context.loadMobilePrBranchIdentity(client, WORKTREE).then((value) => {
              identity = value
              return value
            })
        }),
        state: () => ({ repoContext, identity }),
        dispose: () => {}
      }
    }
  }
}
