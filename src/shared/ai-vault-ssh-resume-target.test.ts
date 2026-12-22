import { describe, expect, it } from 'vitest'
import { canResumeAiVaultSessionOnSshHost } from './ai-vault-ssh-resume-target'

const LOCAL_FILE = '/home/ada/.claude/projects/app/s.jsonl'

describe('canResumeAiVaultSessionOnSshHost', () => {
  it('accepts a session scanned on the target SSH host', () => {
    expect(
      canResumeAiVaultSessionOnSshHost({
        sessionFilePath: '/home/ada/.claude/projects/app/s.jsonl',
        sessionExecutionHostId: 'ssh:builder',
        targetExecutionHostId: 'ssh:builder'
      })
    ).toBe(true)
  })

  it('refuses a session scanned on another SSH host', () => {
    expect(
      canResumeAiVaultSessionOnSshHost({
        sessionFilePath: LOCAL_FILE,
        sessionExecutionHostId: 'ssh:other',
        targetExecutionHostId: 'ssh:builder'
      })
    ).toBe(false)
  })

  it('keeps a transcript-referencing Antigravity resume on the transcript host', () => {
    const sshReference = '/home/ada/.gemini/antigravity-ide/brain/id/transcript_full.jsonl'
    expect(
      canResumeAiVaultSessionOnSshHost({
        sessionFilePath: sshReference,
        sessionExecutionHostId: 'local',
        targetExecutionHostId: 'ssh:builder'
      })
    ).toBe(false)
    expect(
      canResumeAiVaultSessionOnSshHost({
        sessionFilePath: sshReference,
        sessionExecutionHostId: 'ssh:builder',
        targetExecutionHostId: 'ssh:builder'
      })
    ).toBe(true)
  })

  it('refuses a runtime-scanned session', () => {
    expect(
      canResumeAiVaultSessionOnSshHost({
        sessionFilePath: LOCAL_FILE,
        sessionExecutionHostId: 'runtime:devbox',
        targetExecutionHostId: 'ssh:builder'
      })
    ).toBe(false)
  })
})
