import { z } from 'zod'
import { GitHubRepoSelector } from './github-repo-target-params'
import { requiredString } from './rpc-param-primitives'

export const BindableAccounts = GitHubRepoSelector.extend({
  refreshCapability: z.boolean().optional()
})

export const ValidateAccountBinding = GitHubRepoSelector.extend({
  host: requiredString('Missing host'),
  user: requiredString('Missing user')
})
