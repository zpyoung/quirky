import { describe, expect, it } from 'vitest'
import { searchHit } from '../../../../shared/ai-vault-search-test-fixture'
import {
  aiVaultSearchHitToSession,
  canResumeAiVaultSearchHit,
  hasAiVaultSearchHitPath,
  withAiVaultHistoryPreviews
} from './ai-vault-search-session'

describe('aiVaultSearchHitToSession', () => {
  it('uses the selected execution host and only host-provided source fields', () => {
    const hit = { ...searchHit(), executionHostId: 'local' }
    const session = aiVaultSearchHitToSession(hit, 'ssh:paired-host')

    expect(session.executionHostId).toBe('ssh:paired-host')
    expect(session.id).toBe('ssh:paired-host:codex:host-session:/host/transcript.jsonl')
    expect(session.filePath).toBe('/host/transcript.jsonl')
    expect(session.resumeCommand).toBe('host-resume-command')
    expect(session.previewMessages).toEqual([])
  })

  it('does not invent a path or resume command when transport withholds them', () => {
    const hit = {
      ...searchHit(),
      source: { presence: 'unverifiable' as const },
      resumeCommand: undefined
    }
    const session = aiVaultSearchHitToSession(hit, 'runtime:cloud')

    expect(session.filePath).toBe('')
    expect(session.resumeCommand).toBe('')
    expect(canResumeAiVaultSearchHit(hit)).toBe(false)
    expect(hasAiVaultSearchHitPath(hit)).toBe(false)
  })

  it('opens a native chat hit through its owner when transport withholds the command', () => {
    const hit = {
      ...searchHit(),
      source: { presence: 'present' as const },
      resumeCommand: undefined,
      structuredSession: { sessionId: 'native-session', workspaceId: 'host-workspace' }
    }

    expect(canResumeAiVaultSearchHit(hit)).toBe(true)
    expect(hasAiVaultSearchHitPath(hit)).toBe(false)
  })

  it('gates resume and path actions on their own source fields', () => {
    const withoutResume = { ...searchHit(), resumeCommand: undefined }

    expect(canResumeAiVaultSearchHit(withoutResume)).toBe(false)
    expect(hasAiVaultSearchHitPath(withoutResume)).toBe(true)
  })
})

describe('withAiVaultHistoryPreviews', () => {
  const hit = (): ReturnType<typeof aiVaultSearchHitToSession> =>
    aiVaultSearchHitToSession(searchHit(), 'runtime:cloud')

  it('borrows the scanned row preview for a hit with no turns of its own', () => {
    const row = {
      ...hit(),
      filePath: '/host/transcript.jsonl',
      previewMessages: [{ role: 'user' as const, text: 'hello', timestamp: null }],
      firstUserPrompt: 'hello'
    }

    const [merged] = withAiVaultHistoryPreviews([hit()], [row])

    expect(merged.previewMessages).toEqual(row.previewMessages)
    expect(merged.firstUserPrompt).toBe('hello')
  })

  it('leaves a hit alone when the history row is ambiguous or absent', () => {
    const row = {
      ...hit(),
      previewMessages: [{ role: 'user' as const, text: 'x', timestamp: null }]
    }
    const single = hit()

    expect(withAiVaultHistoryPreviews([single], [])[0]).toBe(single)
    expect(withAiVaultHistoryPreviews([single], [row, { ...row, filePath: '/other' }])[0]).toBe(
      single
    )
  })
})
