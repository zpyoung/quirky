import { describe, expect, it } from 'vitest'
import { hostedReviewOptionArgs } from '../github/pr-refresh-candidate-policy'
import { gitOptionsForWorktree } from './git-runtime-options'

describe('git admission tier plumbing', () => {
  it('preserves tiers through the runtime option constructor', () => {
    expect(gitOptionsForWorktree('/repo', { admissionTier: 'interactive' })).toEqual({
      cwd: '/repo',
      admissionTier: 'interactive'
    })
    expect(gitOptionsForWorktree('/repo', { admissionTier: 'background' })).toEqual({
      cwd: '/repo',
      admissionTier: 'background'
    })
  })

  it.each([
    ['manual', 'interactive'],
    ['visible', 'background'],
    ['active', 'background'],
    ['post-push', 'background'],
    ['swr', 'background']
  ] as const)('maps PR refresh reason %s to %s admission', (reason, admissionTier) => {
    const [options] = hostedReviewOptionArgs(
      {
        localGitOptions: {},
        linkedPRNumber: null,
        fallbackPRNumber: null,
        fallbackPRSource: null,
        currentHeadOid: null
      },
      reason
    )
    expect(options?.localGitExecOptions).toEqual({ admissionTier })
  })
})
