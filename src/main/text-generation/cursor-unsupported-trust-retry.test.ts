import { describe, expect, it } from 'vitest'
import type { CommitMessagePlan } from '../../shared/commit-message-plan'
import { cursorUnsupportedTrustRetryPlan } from './cursor-unsupported-trust-retry'

const plan: CommitMessagePlan = {
  binary: 'cursor-agent',
  args: ['--print', '--trust', '--output-format', 'text'],
  stdinPayload: null,
  label: 'Cursor'
}
const rejected = {
  label: 'Cursor',
  exitCode: 1,
  stdout: '',
  stderr: "error: unknown option '--trust'\n"
}

describe('cursorUnsupportedTrustRetryPlan', () => {
  it('drops --trust when an older Cursor rejects it', () => {
    expect(cursorUnsupportedTrustRetryPlan(plan, rejected)?.args).toEqual([
      '--print',
      '--output-format',
      'text'
    ])
  })

  it('leaves other failures and repeated --trust alone', () => {
    expect(cursorUnsupportedTrustRetryPlan(plan, { ...rejected, stderr: 'boom' })).toBeNull()
    expect(
      cursorUnsupportedTrustRetryPlan({ ...plan, args: [...plan.args, '--trust'] }, rejected)
    ).toBeNull()
  })
})
