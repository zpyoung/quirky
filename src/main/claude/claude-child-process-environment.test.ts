import { describe, expect, it } from 'vitest'
import { buildClaudeChildProcessEnv } from './claude-child-process-environment'

describe('Claude child process environment', () => {
  it('can strip child-session stamps reintroduced by a full SDK launch overlay', () => {
    expect(
      buildClaudeChildProcessEnv(
        {
          CLAUDE_CODE_CHILD_SESSION: 'configured-child-session',
          CLAUDE_CODE_SESSION_ID: 'configured-session',
          CLAUDE_CODE_BRIDGE_SESSION_ID: 'configured-bridge-session'
        },
        {
          scrubConfiguredChildSessionStamps: true,
          inheritedEnv: {
            CLAUDE_CODE_CHILD_SESSION: 'inherited-child-session',
            SAFE_VALUE: 'preserved'
          }
        }
      )
    ).toEqual({ SAFE_VALUE: 'preserved' })
  })
})
