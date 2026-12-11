import type { BotPRSnapshot } from '../../../shared/bots/bot-pr-events'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import type { GitHubPRRefreshCandidate } from '../../../shared/github/pull-request-refresh-types'
import { readAvatarAgentPresence } from '../../avatar/avatar-agent-presence'
import { isGatedHomeWorkspace, isGatedSession } from '../../avatar/avatar-session-identity'
import {
  getAuthenticatedViewer,
  getPRForBranchOutcome,
  getRepoSlug,
  listWorkItems,
  mergePR
} from '../../github/client'
import { PR_HEAD_MOVED_MERGE_ERROR } from '../../github/client/merge/merge-pr'
import { addPRRefreshOutcomeObserver, enqueuePRRefresh } from '../../github/pr-refresh-coordinator'
import { applyRegisteredRepoToPRRefreshCandidate } from '../../ipc/github-repo-routing'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/structured-agent-session-registry'
import type { Store } from '../../persistence'
import type { QuirkyRuntimeService } from '../../runtime/quirky-runtime'
import { avatarAgentPresenceDeps } from '../../runtime/rpc/methods/avatar-agent'
import type { BotRuntime } from '../bot-runtime'
import { BotPRAccess } from './bot-pr-access'
import { BotPRChannel } from './bot-pr-channel'
import { BotPRSweep, BotPRSweepRateLimited, type BotSweptPR } from './bot-pr-sweep'
import { BotPRViewer } from './bot-pr-viewer'
import { BotPRWatchFeeder } from './bot-pr-watch'
import { botPRWorktrees, isLocalGitRepo, type BotPRRepo } from './bot-pr-worktrees'
import { chatTurnsFromItems } from './bot-session-access'

const SLUG_TTL_MS = 10 * 60_000
// the PR watch feeds what a hidden window would show; a host with more worktrees rotates them
const WORKTREE_LIST_LIMIT = 500

export type BotPRServices = {
  access: BotPRAccess
  sweep: BotPRSweep
  start(): void
  dispose(): void
}

/**
 * The Pull requests channel on this desktop host: the outcome observer, the watched-PR feeder, the
 * hourly sweep, and the PR and owning-session access the bots' gate uses. Remote-host worktrees and
 * folder workspaces are left out throughout.
 */
export function createBotPRServices(
  runtime: QuirkyRuntimeService,
  store: Store,
  bots: BotRuntime,
  warn: (message: string, fields?: Record<string, unknown>) => void
): BotPRServices {
  const viewer = new BotPRViewer(async () => (await getAuthenticatedViewer())?.login ?? null)
  const viewerLogin = () => viewer.login()
  const repos = (): BotPRRepo[] => store.getRepos().filter(isLocalGitRepo)
  const managed = async () =>
    (await runtime.listManagedWorktrees(undefined, WORKTREE_LIST_LIMIT)).worktrees
  const worktrees = async () =>
    botPRWorktrees(await managed(), store.getRepos(), store.getGitHubCache().pr)
  const slugs = new Map<string, { at: number; slug: Awaited<ReturnType<typeof getRepoSlug>> }>()
  const repoSlug = async (repo: BotPRRepo) => {
    const cached = slugs.get(repo.path)
    if (cached !== undefined && Date.now() - cached.at < SLUG_TTL_MS) {
      return cached.slug
    }
    const slug = await getRepoSlug(repo.path, repo.connectionId ?? null).catch(() => null)
    slugs.set(repo.path, { at: Date.now(), slug })
    return slug
  }
  const readPR = async (repo: BotPRRepo, number: number): Promise<PRInfo | null> => {
    const outcome = await getPRForBranchOutcome(repo.path, '', number, repo.connectionId ?? null)
    return outcome.kind === 'found' ? outcome.pr : null
  }
  const installedHost = async () => {
    await runtime.ensureStructuredAgentSessionHost()
    const host = getStructuredAgentSessionHost()
    if (!host) {
      throw new Error('The agent session host is not installed.')
    }
    return host
  }

  const channel = new BotPRChannel({
    runtime: bots,
    viewerLogin,
    observe: addPRRefreshOutcomeObserver,
    warn
  })
  const hasWatchingBot = () =>
    bots.store
      .listBots()
      .some((bot) => bot.channels.includes('pull-requests') && bots.isRunnable(bot.id))
  const feeder = new BotPRWatchFeeder({
    hasWatchingBot,
    worktrees,
    repos,
    viewerLogin,
    enqueue: (candidate: GitHubPRRefreshCandidate, repo: BotPRRepo) => {
      const registered = store.getRepos().find((entry) => entry.id === repo.id)
      if (registered !== undefined) {
        enqueuePRRefresh(
          applyRegisteredRepoToPRRefreshCandidate(store, registered, candidate),
          'watched',
          20
        )
      }
    },
    warn
  })
  const sweep = new BotPRSweep({
    repos,
    allWorktrees: async () =>
      (await managed()).map((worktree) => ({
        repoId: worktree.repoId,
        branch: worktree.branch.replace(/^refs\/heads\//, ''),
        linkedPRNumber: worktree.linkedPR
      })),
    viewerLogin,
    listAuthoredOpenPRs: async (repo, login): Promise<BotSweptPR[]> => {
      try {
        const listed = await listWorkItems(
          repo.path,
          50,
          `is:pr is:open author:${login}`,
          1,
          undefined,
          repo.connectionId ?? null
        )
        return listed.items.flatMap((item) =>
          item.type === 'pr'
            ? [{ number: item.number, url: item.url, headRefName: item.branchName ?? null }]
            : []
        )
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (/rate limit/i.test(message)) {
          throw new BotPRSweepRateLimited(message)
        }
        warn('the PR sweep could not list a repo', { repoId: repo.id, error: message })
        return []
      }
    },
    readPR,
    ingest: (snapshot: BotPRSnapshot, pr: PRInfo) => channel.ingest(snapshot, pr),
    getSetting: (key) => bots.store.getSetting(key),
    setSetting: (key, value) => bots.store.setSetting(key, value),
    isGitHubRepo: async (repo) => (await repoSlug(repo)) !== null,
    warn
  })
  const presence = avatarAgentPresenceDeps(runtime)
  const access = new BotPRAccess({
    store: bots.store,
    resolve: { repos, worktrees, repoSlug, readPR },
    session: {
      agentRows: async () =>
        (await runtime.getWorktreePs()).worktrees.map((row) => ({
          worktreeId: row.worktreeId,
          agents: row.agents
        })),
      terminalHandle: (paneKey) => runtime.getTerminalHandleForPaneKey(paneKey),
      chatRunning: (sessionId) =>
        getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId) != null,
      isGatedSession: (sessionId) => isGatedSession(sessionId) || bots.isBotSession(sessionId),
      isGatedWorkspace: (worktreeId) => isGatedHomeWorkspace(worktreeId),
      lastPersonInputAt: async (target) =>
        (await readAvatarAgentPresence(presence, target, Date.now())).lastPersonInputAt,
      lastSessionMessage: (targetKey) => bots.store.lastSessionMessage(targetKey),
      botName: (botId) => bots.store.getBot(botId)?.name ?? 'A bot',
      readChat: async (sessionId, limit) => {
        const host = await installedHost()
        const { page } = await host.history(
          { sessionId, direction: 'tail', limit: limit * 4 },
          'own-agent'
        )
        return chatTurnsFromItems(page.items, limit)
      },
      readTerminal: async (handle, lines) =>
        (await runtime.readTerminal(handle, { limit: lines })).tail.join('\n')
    },
    viewerLogin,
    merge: (pr, method, headSha) =>
      mergePR(pr.repo.path, pr.number, method, pr.repo.connectionId ?? null, null, headSha),
    headMovedError: PR_HEAD_MOVED_MERGE_ERROR
  })
  let pruneTimer: ReturnType<typeof setInterval> | null = null
  return {
    access,
    sweep,
    start: () => {
      channel.start()
      feeder.start()
      channel.prune()
      pruneTimer ??= setInterval(() => channel.prune(), 24 * 60 * 60_000)
      pruneTimer.unref?.()
    },
    dispose: () => {
      feeder.dispose()
      channel.dispose()
      if (pruneTimer !== null) {
        clearInterval(pruneTimer)
        pruneTimer = null
      }
    }
  }
}
