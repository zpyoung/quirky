import { z } from 'zod'
import { GitHubRepoSelector, SlugRepo } from './github-repo-target-params'
import { requiredString } from './rpc-param-primitives'
import { IssueUpdate } from './github-issue-update-params'

export const Issue = GitHubRepoSelector.extend({
  number: z.number().int().positive()
})

export const CreateIssue = GitHubRepoSelector.extend({
  title: requiredString('Missing title'),
  body: z.string(),
  labels: z.array(z.string()).optional(),
  assignees: z.array(z.string()).optional()
})

export const UpdateIssue = GitHubRepoSelector.extend({
  number: z.number().int().positive(),
  updates: IssueUpdate,
  ownerRepo: SlugRepo.optional()
})

export const IssueComment = GitHubRepoSelector.extend({
  number: z.number().int().positive(),
  body: requiredString('Comment body required'),
  type: z.enum(['issue', 'pr']).optional(),
  prRepo: SlugRepo.nullable().optional()
})
