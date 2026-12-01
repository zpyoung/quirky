import { findClosingIssueIds, findIssueIdsInText } from '../../shared/issues/issue-ids'
import type { IssueActor, IssueLinkedWork, IssueRecord } from '../../shared/issues/issue-types'
import { IssuesError } from '../../shared/issues/issues-error'
import type { CheckStatus, PRInfo } from '../../shared/github/pull-request-types'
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
  'resolveProjectKey' | 'summary' | 'list' | 'get' | 'link' | 'update'
>

const LINKING_ACTOR: IssueActor = { kind: 'unknown-agent' }
const VIA_PRECEDENCE: readonly PrLinkVia[] = ['started', 'branch', 'title', 'body']
const CLOSING_VIAS: ReadonlySet<PrLinkVia> = new Set(['started', 'branch', 'title'])
const FOLDER_KEY_PREFIX = 'folder:'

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
    const body = await this.bodyFor(scope.key, pr, fetchBody)
    const candidates = await this.collectCandidates(scope, worktreeId, pr, body)
    if (candidates.length === 0) {
      return
    }
    const closingIds = new Set(pr.state === 'merged' ? findClosingIssueIds(body, scope.prefix) : [])
    for (const { via, issue } of candidates) {
      const previous = previousPrLink(issue, pr.number)
      await this.service.link(
        { id: issue.id, target: { project: scope.key }, work: this.prLink(pr, via) },
        LINKING_ACTOR
      )
      const closes = CLOSING_VIAS.has(via) || closingIds.has(issue.id)
      if (pr.state === 'merged' && closes && isOpen(issue) && previous?.state !== 'merged') {
        await this.service.update(
          { id: issue.id, target: { project: scope.key }, status: 'done' },
          LINKING_ACTOR
        )
      }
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

  private async bodyFor(
    key: string,
    pr: PRInfo,
    fetchBody: ObservedPullRequest['fetchBody']
  ): Promise<string> {
    const cacheKey = `${key}#${pr.number}`
    const cached = this.bodies.get(cacheKey)
    const merged = pr.state === 'merged'
    if (!fetchBody || (cached && (!merged || cached.fetchedWhileMerged))) {
      return cached?.body ?? ''
    }
    try {
      const body = (await fetchBody()) ?? ''
      this.bodies.set(cacheKey, { body, fetchedWhileMerged: merged })
      return body
    } catch {
      return cached?.body ?? ''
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

    const { issues } = await this.service.list({ target, worktreeId })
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

  private prLink(pr: PRInfo, via: PrLinkVia): PrLink {
    return {
      kind: 'pr',
      provider: 'github',
      number: pr.number,
      url: pr.url,
      title: pr.title,
      state: pr.state,
      checks: checksFor(pr.checksStatus),
      via
    }
  }
}
