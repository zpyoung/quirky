import type { GitHubWorkItemDetails } from '../../../src/shared/github/work-item-types'
import type { RpcSendParams } from '../../../src/shared/rpc-contract/rpc-send-params'
import { parseTaskQuery, tokenizeSearchQuery } from '../../../src/shared/task-query'

type Issue = GitHubWorkItemDetails['item']

export type MobileTaskParams = Partial<
  Pick<RpcSendParams<'github.listWorkItems'>, 'query' | 'limit' | 'page'> &
    Pick<RpcSendParams<'github.workItemDetails'>, 'number'> &
    Pick<RpcSendParams<'github.updateIssue'>, 'repo' | 'updates'>
>

export function createMobileTaskActions(repoId: string, issues: Issue[]) {
  return (method: string, params?: MobileTaskParams) => {
    switch (method) {
      case 'github.listWorkItems':
      case 'github.countWorkItems': {
        const query = parseTaskQuery(params?.query ?? '')
        const searchTerms = tokenizeSearchQuery(query.freeText.toLowerCase())
        const items = issues.filter(
          (item) =>
            (query.scope === 'all' || query.scope === item.type) &&
            (!query.state || query.state === 'all' || query.state === item.state) &&
            !query.draft &&
            !query.assignee &&
            !query.reviewRequested &&
            !query.reviewedBy &&
            (!query.authors.length || query.authors.some((author) => author === item.author)) &&
            query.labels.every((label) => item.labels.includes(label)) &&
            searchTerms.every((term) => item.title.toLowerCase().includes(term))
        )
        if (method === 'github.countWorkItems') {
          return items.length
        }
        const limit = params?.limit ?? items.length
        const offset = ((params?.page ?? 1) - 1) * limit
        return { items: items.slice(offset, offset + limit) }
      }
      case 'github.workItemDetails': {
        const item = issues.find((issue) => issue.number === params?.number)
        return item
          ? ({
              item,
              body: 'Check the workspace list at phone and tablet widths, then review the file preview.',
              comments: [],
              assignees: []
            } satisfies GitHubWorkItemDetails)
          : null
      }
      case 'github.updateIssue': {
        const state = params?.updates?.state
        if (state !== 'open' && state !== 'closed') {
          return { ok: false, error: 'The fixture supports opening and closing issues only.' }
        }
        const issue = issues.find((item) => item.number === params?.number)
        if (!issue || params?.repo !== `id:${repoId}`) {
          return { ok: false, error: 'The fixture issue does not exist in this repository.' }
        }
        issue.state = state
        return { ok: true }
      }
      default:
        return undefined
    }
  }
}
