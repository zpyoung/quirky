import type { AgentMessageSource } from '../../../shared/agent-session-message-source'
import {
  BOT_SESSION_READ_TERMINAL_LINES,
  BOT_SESSION_READ_TURNS
} from '../../../shared/bots/bot-limits'
import { sanitizePRText, snapshotFromPR } from '../../../shared/bots/bot-pr-events'
import {
  BOT_OPEN_ITEM_STATUSES,
  type BotItem,
  type BotItemActivityKind,
  type BotSessionRole
} from '../../../shared/bots/bot-types'
import { BOT_VERB_ARGS } from '../../../shared/bots/bot-verbs'
import type { GitHubPRMergeMethod } from '../../../shared/github/pull-request-types'
import {
  formatQuirkySessionAddress,
  isQuirkySessionId
} from '../../../shared/quirky-session-address'
import type { GateBotPRPort } from '../../avatar/avatar-gate-bots'
import { AvatarGateError } from '../../avatar/avatar-gate-contract'
import { agentMessageSender } from '../../runtime/orchestration/agent-message-sender'
import type { BotStore } from '../bot-store'
import { resolveBotPR, type BotPRResolveDeps, type ResolvedBotPR } from './bot-pr-resolve'
import {
  describeOwner,
  findOwningSession,
  ownerReadLine,
  readOwningSession,
  type BotOwner,
  type BotSessionAccessDeps
} from './bot-session-access'

export type BotPRAccessDeps = {
  store: Pick<
    BotStore,
    'getItem' | 'getBot' | 'addActivity' | 'lastSessionMessage' | 'recordSessionMessage'
  >
  resolve: BotPRResolveDeps
  session: BotSessionAccessDeps
  viewerLogin(): Promise<string | null>
  /** `mergePR` pinned to `headSha`, for a PR with no local worktree. */
  merge(
    pr: ResolvedBotPR,
    method: GitHubPRMergeMethod,
    headSha: string
  ): Promise<{ ok: true } | { ok: false; error: string }>
  /** The provider's refusal when the head moved under a pinned merge. */
  headMovedError: string
  now?: () => number
}

/**
 * The PR's head branch as `worktree.create` takes it, or null when the read has none or it isn't
 * a plain git branch name, so it can't carry a line break or a Quirky header.
 */
function checkoutBranch(headRefName: string | undefined): string | null {
  return headRefName !== undefined &&
    headRefName.length > 0 &&
    headRefName.length <= 255 &&
    !/[\p{Cc}\p{Cf}\s\[\]\\~^:?*]|\.\.|@\{|^[-/.]|[/.]$|\.lock$/u.test(headRefName)
    ? headRefName
    : null
}

/** The sender a bot's message shows in the chat it lands in: the bot by name, from its own chat. */
export function botMessageSource(name: string, botSessionId: string): AgentMessageSource {
  return {
    kind: 'agent',
    senders: isQuirkySessionId(botSessionId)
      ? [agentMessageSender(formatQuirkySessionAddress(botSessionId), null, () => name)]
      : [{ party: { address: 'bot', terminalHandle: null, quirkySessionId: null }, name }],
    orchestration: null
  }
}

/**
 * A bot's reach into your PRs and the sessions that own them. Every call starts from a PR the bot
 * names and resolves it here, so only agent sessions in your local worktrees are ever reachable,
 * and never the avatar's, a bot's or a Slack or Gmail chat.
 */
export class BotPRAccess implements GateBotPRPort {
  constructor(private readonly deps: BotPRAccessDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  resolve(ref: string): Promise<ResolvedBotPR | null> {
    return resolveBotPR(this.deps.resolve, ref)
  }

  readPR(pr: ResolvedBotPR) {
    return this.deps.resolve.readPR(pr.repo, pr.number)
  }

  async mergeWithoutWorktree(pr: ResolvedBotPR, method: GitHubPRMergeMethod, headSha: string) {
    const merged = await this.deps.merge(pr, method, headSha)
    return merged.ok
      ? merged
      : {
          ok: false as const,
          error: merged.error,
          headMoved: merged.error === this.deps.headMovedError
        }
  }

  viewerLogin(): Promise<string | null> {
    return this.deps.viewerLogin()
  }

  owner(pr: ResolvedBotPR): Promise<BotOwner | null> {
    return findOwningSession(this.deps.session, pr)
  }

  openItem(role: BotSessionRole, itemId: string): BotItem | null {
    const item = this.deps.store.getItem(itemId)
    if (
      item === null ||
      item.botId !== role.botId ||
      !BOT_OPEN_ITEM_STATUSES.includes(item.status) ||
      (role.origin === 'outsider' && (item.chatId !== role.chatId || item.askedBy !== 'outsider'))
    ) {
      return null
    }
    return item
  }

  activity(itemId: string, kind: BotItemActivityKind, text: string): void {
    this.deps.store.addActivity(itemId, kind, text)
  }

  lastSessionMessage(targetKey: string): { botId: string; at: number } | null {
    return this.deps.store.lastSessionMessage(targetKey)
  }

  recordSessionMessage(targetKey: string, botId: string, at: number): void {
    this.deps.store.recordSessionMessage(targetKey, botId, at)
  }

  botSource(role: BotSessionRole & { sessionId: string }): AgentMessageSource {
    return botMessageSource(this.deps.store.getBot(role.botId)?.name ?? 'A bot', role.sessionId)
  }

  private requireItem(role: BotSessionRole, itemId: string): BotItem {
    const item = this.openItem(role, itemId)
    if (item === null) {
      throw new AvatarGateError(
        'avatar_verb_refused',
        `Item ${itemId} is not an open item of yours.`
      )
    }
    return item
  }

  private async requirePR(ref: string): Promise<ResolvedBotPR> {
    const pr = await this.resolve(ref)
    if (pr === null) {
      throw new AvatarGateError(
        'avatar_target_unresolved',
        `${ref} is not a PR in your repos here.`
      )
    }
    return pr
  }

  /** Runs `bot_pr_read`, `bot_pr_owner` or `bot_session_read` once the gate passed it. */
  async runRead(verb: string, args: unknown, role: BotSessionRole): Promise<unknown> {
    switch (verb) {
      case 'bot_pr_read': {
        const { pr: ref } = BOT_VERB_ARGS.bot_pr_read.parse(args)
        const pr = await this.requirePR(ref)
        const snapshot = snapshotFromPR(pr.pr, pr.worktrees.length > 0)
        return {
          pr: {
            key: pr.key,
            number: pr.number,
            repo: snapshot?.repoSlug ?? null,
            state: pr.pr.state,
            headSha: pr.pr.headSha ?? null,
            checks: pr.pr.checksStatus,
            failingCount: snapshot?.failingCount ?? 0,
            mergeable: pr.pr.mergeable,
            reviewDecision: pr.pr.reviewDecision ?? null,
            hasWorktree: pr.worktrees.length > 0,
            worktreeIds: pr.worktrees.map(({ id }) => id),
            headBranch: checkoutBranch(pr.pr.headRefName),
            title: sanitizePRText(pr.pr.title, 200)
          },
          untrusted: ['pr.title', 'pr.headBranch']
        }
      }
      case 'bot_pr_owner': {
        const { pr: ref, itemId } = BOT_VERB_ARGS.bot_pr_owner.parse(args)
        const item = this.requireItem(role, itemId)
        const owner = await this.owner(await this.requirePR(ref))
        this.activity(item.id, 'owner-read', ownerReadLine(owner, this.now()))
        return describeOwner(this.deps.session, owner)
      }
      case 'bot_session_read': {
        const { pr: ref, itemId, limit } = BOT_VERB_ARGS.bot_session_read.parse(args)
        const item = this.requireItem(role, itemId)
        const owner = await this.owner(await this.requirePR(ref))
        this.activity(item.id, 'owner-read', ownerReadLine(owner, this.now()))
        return readOwningSession(
          this.deps.session,
          owner,
          limit ?? BOT_SESSION_READ_TURNS,
          BOT_SESSION_READ_TERMINAL_LINES
        )
      }
      default:
        throw new AvatarGateError('avatar_verb_refused', `${verb} is not a PR read verb.`)
    }
  }
}
