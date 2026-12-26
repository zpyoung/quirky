import { test as base, expect } from './quirky-app'
import { provideOwnTestRepository } from './seeded-test-repo'

export { expect }

export const test = base.extend({
  // Git indexes and remotes must not survive between generation scenarios.
  seededRepoPath: provideOwnTestRepository
})
