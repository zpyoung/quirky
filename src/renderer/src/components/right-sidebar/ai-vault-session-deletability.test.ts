import { describe, expect, it } from 'vitest'
import {
  aiVaultSessionDeleteBlockedReason as blockedReasonForHost,
  type AiVaultSessionDeleteHost
} from './ai-vault-session-deletability'

const LOCAL_HOST: AiVaultSessionDeleteHost = { label: 'This computer', deleteSupported: true }
const aiVaultSessionDeleteBlockedReason = (
  session: Parameters<typeof blockedReasonForHost>[0]
): string | null => blockedReasonForHost(session, LOCAL_HOST)

// translate() with no loaded catalog returns the English fallback, so these
// assertions pin the English copy as well as the gate order.
const NON_LOCAL = 'Only sessions on this device can be deleted.'
const SYNTHETIC = "This session can't be deleted from Quirky."

const localGeminiSession = {
  agent: 'gemini' as const,
  executionHostId: 'local' as const,
  filePath: '/home/user/.gemini/sessions/log.jsonl'
}

describe('aiVaultSessionDeleteBlockedReason', () => {
  it('offers Delete for a deletable agent on a local, real path', () => {
    expect(aiVaultSessionDeleteBlockedReason(localGeminiSession)).toBeNull()
  })

  it('offers Delete for a directory-shaped agent (claude)', () => {
    expect(
      aiVaultSessionDeleteBlockedReason({
        agent: 'claude',
        executionHostId: 'local',
        filePath: '/home/user/.claude/projects/-proj/sess-1.jsonl'
      })
    ).toBeNull()
  })

  it('blocks ssh-hosted sessions regardless of agent', () => {
    expect(
      aiVaultSessionDeleteBlockedReason({ ...localGeminiSession, executionHostId: 'ssh:dev-box' })
    ).toBe(NON_LOCAL)
  })

  it('offers Delete on a server-hosted session unless the server predates it', () => {
    const session = { ...localGeminiSession, executionHostId: 'runtime:gpu-box' as const }
    const host = (deleteSupported: boolean | null): AiVaultSessionDeleteHost => ({
      label: 'GPU box',
      deleteSupported
    })
    expect(blockedReasonForHost(session, host(true))).toBeNull()
    expect(blockedReasonForHost(session, host(null))).toBeNull()
    expect(blockedReasonForHost(session, host(false))).toBe(
      'Update GPU box to delete its sessions from here.'
    )
  })

  it('blocks a synthetic OpenCode SQLite row identity', () => {
    expect(
      aiVaultSessionDeleteBlockedReason({
        agent: 'opencode',
        executionHostId: 'local',
        filePath: '/home/user/.opencode/db.sqlite#sess_123'
      })
    ).toBe(SYNTHETIC)
  })

  it('names the agent without explaining why it is unsupported', () => {
    expect(
      aiVaultSessionDeleteBlockedReason({
        agent: 'opencode',
        executionHostId: 'local',
        filePath: '/home/user/.opencode/sessions/log.jsonl'
      })
    ).toBe("OpenCode sessions can't be deleted from Quirky.")
  })

  it('gives a multi-cause agent (antigravity) the same single sentence', () => {
    expect(
      aiVaultSessionDeleteBlockedReason({
        agent: 'antigravity',
        executionHostId: 'local',
        filePath: '/home/user/.antigravity/brain/conv-1/.system_generated/logs/transcript.jsonl'
      })
    ).toBe("Antigravity sessions can't be deleted from Quirky.")
  })

  it('prioritizes the host gate over the unsupported-agent reason', () => {
    expect(
      aiVaultSessionDeleteBlockedReason({
        agent: 'claude',
        executionHostId: 'ssh:dev-box',
        filePath: '/home/user/.claude/sessions/sess-dir/log.jsonl'
      })
    ).toBe(NON_LOCAL)
  })
})
