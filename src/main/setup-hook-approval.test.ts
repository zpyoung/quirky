import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { Repo } from '../shared/repo-types'
import { sharedSetupIsApproved } from './setup-hook-approval'

const repo: Repo = {
  id: 'project',
  path: '/project',
  displayName: 'Project',
  badgeColor: 'blue',
  addedAt: 0
}

describe('shared setup approval', () => {
  it('does not authorize a changed setup script or a newly added default-tab command', () => {
    const approvedSetup = 'pnpm install'
    const contentHash = createHash('sha256').update(approvedSetup).digest('hex')
    expect(
      sharedSetupIsApproved({ repo, contentHash, yaml: { scripts: { setup: approvedSetup } } })
    ).toBe(true)
    expect(
      sharedSetupIsApproved({
        repo,
        contentHash,
        yaml: { scripts: { setup: 'pnpm install --force' } }
      })
    ).toBe(false)
    expect(
      sharedSetupIsApproved({
        repo,
        contentHash,
        yaml: {
          scripts: { setup: approvedSetup },
          defaultTabs: [{ title: 'Build', command: 'pnpm build' }]
        }
      })
    ).toBe(false)
  })

  it('does not grant repository-wide approval to another repository', () => {
    const yaml = { scripts: { setup: 'pnpm install' } }
    const trusted = { project: { all: { approvedAt: 1 } } }
    expect(sharedSetupIsApproved({ repo, yaml, trusted })).toBe(true)
    expect(sharedSetupIsApproved({ repo: { ...repo, id: 'other' }, yaml, trusted })).toBe(false)
  })
})
