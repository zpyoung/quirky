import { z } from 'zod'
import { GitHubRepoSelector, SlugRepo } from './github-repo-target-params'
import { OptionalFiniteNumber, OptionalString, requiredString } from './rpc-param-primitives'

export const WorkItemsList = GitHubRepoSelector.extend({
  limit: OptionalFiniteNumber,
  query: OptionalString,
  page: z.number().int().positive().optional(),
  noCache: z.boolean().optional()
})

export const IssuesList = GitHubRepoSelector.extend({
  limit: OptionalFiniteNumber
})

export const WorkItem = GitHubRepoSelector.extend({
  number: z.number().int().positive(),
  type: z.enum(['issue', 'pr']).optional()
})

export const WorkItemByOwnerRepo = GitHubRepoSelector.extend({
  owner: requiredString('Missing owner'),
  ownerRepo: requiredString('Missing repo'),
  // Why: Enterprise host identity must survive RPC parsing; Zod strips
  // undeclared fields before the runtime can host-qualify gh requests.
  host: OptionalString,
  number: z.number().int().positive(),
  type: z.enum(['issue', 'pr'])
})

export const WorkItemDetails = WorkItem.extend({
  userRefresh: z.boolean().optional(),
  ownerRepo: SlugRepo.optional()
})

/** Labels and assignees of `ownerRepo` when the item lives outside the repo's own remote. */
export const RepoMetadata = GitHubRepoSelector.extend({ ownerRepo: SlugRepo.optional() })

export const WorkItemsCount = GitHubRepoSelector.extend({
  query: OptionalString
})

export const RateLimit = z.object({
  force: z.boolean().optional()
})
