import { describe, expect, it } from 'vitest'
import { buildAiVaultResumeCommand } from './ai-vault-resume-command'
import { tokenizeCommandLine } from './agent-command-line-entrypoint'
import { antigravityTranscriptReferencePrompt } from './antigravity-session-origin'

describe('Antigravity transcript reference launch', () => {
  it.each(['antigravity-ide', 'antigravity'])(
    'starts a new conversation for %s and preserves the explicit transcript argument',
    (origin) => {
      const path = `/home/example/.gemini/${origin}/brain/same-id/.system_generated/logs/transcript_full.jsonl`
      const command = buildAiVaultResumeCommand({
        agent: 'antigravity',
        sessionId: 'same-id',
        cwd: null,
        platform: 'linux',
        resumeFilePath: path
      })
      expect(tokenizeCommandLine(command)).toEqual([
        'agy',
        '--prompt-interactive',
        antigravityTranscriptReferencePrompt(path)
      ])
      expect(command).not.toContain('--conversation')
    }
  )
  it('quotes hostile path text as one prompt argument', () => {
    const path = `/tmp/a'$(touch forbidden)/.gemini/antigravity-ide/brain/id/.system_generated/logs/transcript.jsonl`
    const command = buildAiVaultResumeCommand({
      agent: 'antigravity',
      sessionId: 'id',
      cwd: null,
      platform: 'linux',
      resumeFilePath: path
    })
    expect(tokenizeCommandLine(command)).toEqual([
      'agy',
      '--prompt-interactive',
      antigravityTranscriptReferencePrompt(path)
    ])
  })
})
