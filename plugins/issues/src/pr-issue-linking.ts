import { findClosingIssueIds, findIssueIdsInText } from './issue-ids'
import type { IssueActor, IssueLinkedWork, IssueRecord } from './issue-types'
import { IssuesError } from './issues-error'
import type { CheckStatus, PRInfo } from './pull-request'
import type { IssuesService } from './issues-service'

type PrLinkVia = Extract<IssueLinkedWork, { kind: 'pr' }>['via']
type PrLink = Extract<IssueLinkedWork, { kind: 'pr' }>

export type ObservedPullRequest = {
  worktreeId: string
  pr: PRInfo
  /** Supplied by the desktop, which owns the GitHub client; absent means the body is unknown. */
  fetchBody?: () => Promise<string | null>
}

export type PullRequestIssueLinkerService = Pick<
  IssuesService,
  'resolveProjectKey' | 'summary' | 'list' | 'get' | 'link' | 'update' | 'comment'
>

const LINKING_ACTOR: IssueActor = { kind: 'unknown-agent' }
const VIA_PRECEDENCE: readonly PrLinkVia[] = ['started', 'branch', 'title', 'body']
const CLOSING_VIAS: ReadonlySet<PrLinkVia> = new Set(['started', 'branch', 'title'])
const FOLDER_KEY_PREFIX = 'folder:'
const MAX_SUMMARY_LENGTH = 20000

type Candidate = { via: PrLinkVia; issue: IssueRecord }

function isOpen(issue: IssueRecord): boolean {
  return issue.status !== 'done' && issue.status !== 'canceled'
}

function checksFor(status: CheckStatus): NonNullable<PrLink['checks']> {
  return status === 'neutral' ? 'none' : status
}

function previousPrLink(issue: IssueRecord, number: number): PrLink | undefined {
  return issue.linkedWork.find(
    (work): work is PrLink => work.kind === 'pr' && work.number === number
  )
}

/**
 * Links a worktree's pull request to the issues it names and closes them once it merges.
 * Every issue already holding a link to the PR is refreshed on each observation.
 * Electron-free: the GitHub body fetch arrives as a callback with each observation.
 */
export class PullRequestIssueLinker {
  private readonly bodies = new Map<string, { body: string; fetchedWhileMerged: boolean }>()
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly service: PullRequestIssueLinkerService) {}

  /** Observations run one at a time so a poll never races the close it triggered. */
  observe(input: ObservedPullRequest): Promise<void> {
    const run = this.queue.then(() => this.link(input))
    this.queue = run.catch((error) => {
      console.error('[issues] pull request linking failed', error)
    })
    return this.queue
  }

  private async link({ worktreeId, pr, fetchBody }: ObservedPullRequest): Promise<void> {
    const scope = await this.resolveScope(worktreeId)
    if (!scope) {
      return
    }
    const { body, complete } = await this.bodyFor(scope.key, pr, fetchBody)
    const candidates = await this.collectCandidates(scope, worktreeId, pr, body)
    const closingIds = new Set(pr.state === 'merged' ? findClosingIssueIds(body, scope.prefix) : [])
    const failures: unknown[] = []
    for (const candidate of candidates) {
      try {
        await this.reconcile(scope.key, pr, candidate, closingIds, { body, complete })
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, 'pull request linking failed for some issues')
    }
  }

  /**
   * Writes the PR link only after the close it owes has succeeded, because a link already in
   * the merged state is what stops a later observation from re-closing a reopened issue. While
   * the closing decision is still unknowable or unfinished the link keeps its earlier state.
   */
  private async reconcile(
    key: string,
    pr: PRInfo,
    { via, issue }: Candidate,
    closingIds: ReadonlySet<string>,
    { body, complete: bodyComplete }: { body: string; complete: boolean }
  ): Promise<void> {
    const target = { project: key }
    let state = pr.state
    const previous = previousPrLink(issue, pr.number)
    if (pr.state === 'merged' && previous?.state !== 'merged' && isOpen(issue)) {
      if (CLOSING_VIAS.has(via) || closingIds.has(issue.id)) {
        await this.service.update({ id: issue.id, target, status: 'done' }, LINKING_ACTOR)
        await this.recordSummary(issue.id, target, body)
      } else if (!bodyComplete) {
        state = previous?.state ?? 'open'
      }
    }
    await this.service.link(
      { id: issue.id, target, work: this.prLink(pr, via, state) },
      LINKING_ACTOR
    )
  }

  /** The PR description is the agent's own account of the change, so the closed issue keeps it. */
  private async recordSummary(id: string, target: { project: string }, body: string) {
    const summary = body.trim().slice(0, MAX_SUMMARY_LENGTH)
    if (summary) {
      await this.service.comment({ id, target, body: summary }, LINKING_ACTOR)
    }
  }

  private async resolveScope(worktreeId: string): Promise<{ key: string; prefix: string } | null> {
    let key: string
    try {
      key = await this.service.resolveProjectKey({ workspace: worktreeId })
    } catch (error) {
      if (error instanceof IssuesError) {
        return null
      }
      throw error
    }
    if (key.startsWith(FOLDER_KEY_PREFIX)) {
      return null
    }
    const { perProject } = await this.service.summary({ target: { project: key } })
    const prefix = perProject.find((project) => project.projectKey === key)?.prefix
    return prefix ? { key, prefix } : null
  }

  /** `complete` is false when a needed fetch failed, so the body may lack a closing keyword. */
  private async bodyFor(
    key: string,
    pr: PRInfo,
    fetchBody: ObservedPullRequest['fetchBody']
  ): Promise<{ body: string; complete: boolean }> {
    const cacheKey = `${key}#${pr.number}`
    const cached = this.bodies.get(cacheKey)
    const merged = pr.state === 'merged'
    if (!fetchBody || (cached && (!merged || cached.fetchedWhileMerged))) {
      return { body: cached?.body ?? '', complete: true }
    }
    try {
      const body = await fetchBody()
      if (body === null) {
        return { body: cached?.body ?? '', complete: false }
      }
      this.bodies.set(cacheKey, { body, fetchedWhileMerged: merged })
      return { body, complete: true }
    } catch {
      return { body: cached?.body ?? '', complete: false }
    }
  }

  private async collectCandidates(
    scope: { key: string; prefix: string },
    worktreeId: string,
    pr: PRInfo,
    body: string
  ): Promise<Candidate[]> {
    const target = { project: scope.key }
    const byId = new Map<string, Candidate>()
    const add = (via: PrLinkVia, issue: IssueRecord): void => {
      const existing = byId.get(issue.id)
      if (!existing || VIA_PRECEDENCE.indexOf(via) < VIA_PRECEDENCE.indexOf(existing.via)) {
        byId.set(issue.id, { via, issue })
      }
    }

    const { issues } = await this.service.list({ target, limit: Number.MAX_SAFE_INTEGER })
    for (const issue of issues) {
      if (issue.linkedWork.some((w) => w.kind === 'worktree' && w.worktreeId === worktreeId)) {
        add('started', issue)
      }
    }
    const named: [PrLinkVia, string][] = [
      ['branch', pr.headRefName ?? ''],
      ['title', pr.title],
      ['body', body]
    ]
    for (const [via, text] of named) {
      for (const id of findIssueIdsInText(text, scope.prefix)) {
        const issue = await this.findIssue(id, target)
        if (issue) {
          add(via, issue)
        }
      }
    }
    // an issue whose mention was removed keeps its link, but only the weakest reason
    for (const issue of issues) {
      if (previousPrLink(issue, pr.number)) {
        add('body', issue)
      }
    }
    return [...byId.values()]
  }

  private async findIssue(
    id: string,
    target: { project: string }
  ): Promise<IssueRecord | undefined> {
    try {
      return (await this.service.get({ id, target })).issue
    } catch (error) {
      if (error instanceof IssuesError && error.code === 'not_found') {
        return undefined
      }
      throw error
    }
  }

  private prLink(pr: PRInfo, via: PrLinkVia, state: PrLink['state']): PrLink {
    return {
      kind: 'pr',
      provider: 'github',
      number: pr.number,
      url: pr.url,
      title: pr.title,
      state,
      checks: checksFor(pr.checksStatus),
      via
    }
  }
}
