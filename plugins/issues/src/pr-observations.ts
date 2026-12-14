import type { Context, PullRequestObservation } from '@quirky/plugin-sdk'
import { openStore } from './profile.mjs'
import { IssueStore } from './issue-store'
import { IssuesService } from './issues-service'
import { PullRequestIssueLinker } from './pr-issue-linking'

// Reuse ordering across event calls. Every observation reopens only the live
// generation and resolves the workspace against current owner grants.
export function observePullRequests(cancelled: () => boolean) {
  let tail: Promise<void> = Promise.resolve()
  return (ctx: Pick<Context, 'projects' | 'profile'>, event: PullRequestObservation) => {
    const run = tail.then(async () => {
      const { projectKey, worktreeId, pr, body } = event
      const catalog = await ctx.projects.catalog()
      if (
        cancelled() ||
        !catalog.approved.includes(projectKey) ||
        !catalog.worktrees.some((t) => t.id === worktreeId)
      ) {
        return
      }
      const { path, generation } = await ctx.profile.directory()
      if (!generation || cancelled()) {
        return
      }
      const store = new IssueStore(openStore(path), () => {
        if (cancelled()) {
          throw new Error('stale_generation')
        }
      })
      try {
        const service = new IssuesService({
          db: store,
          catalog: () => catalog,
          approved: () => new Set([projectKey])
        })
        if ((await service.resolveProjectKey({ workspace: worktreeId })) !== projectKey) {
          return
        }
        await new PullRequestIssueLinker(service).observe({
          worktreeId,
          pr,
          fetchBody: async () => body
        })
      } finally {
        store.close()
      }
    })
    tail = run.catch(() => {})
    return run
  }
}
