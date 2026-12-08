import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  canOpenAiVaultSessionLogInQuirky,
  canUseLocalAiVaultSessionPathActions,
  isSyntheticAiVaultSessionPath,
  revealAiVaultSessionPath
} from './ai-vault-session-path-actions'

const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))

describe('canUseLocalAiVaultSessionPathActions', () => {
  it('allows OS path actions for local session history', () => {
    expect(canUseLocalAiVaultSessionPathActions('local')).toBe(true)
  })

  it('blocks OS path actions for non-local or unknown session history', () => {
    expect(canUseLocalAiVaultSessionPathActions('ssh:dev-box')).toBe(false)
    expect(canUseLocalAiVaultSessionPathActions('runtime:gpu-box')).toBe(false)
    expect(canUseLocalAiVaultSessionPathActions(undefined)).toBe(false)
  })
})

describe('isSyntheticAiVaultSessionPath', () => {
  it('treats OpenCode `<database>#<sessionId>` identities as synthetic', () => {
    expect(isSyntheticAiVaultSessionPath('/home/user/.opencode/db.sqlite#sess_123')).toBe(true)
  })

  it('treats ordinary JSONL/JSON transcript paths as real', () => {
    expect(isSyntheticAiVaultSessionPath('/home/user/.claude/sessions/log.jsonl')).toBe(false)
    expect(isSyntheticAiVaultSessionPath('C:\\Users\\a\\.codex\\log.json')).toBe(false)
  })
})

describe('canOpenAiVaultSessionLogInQuirky', () => {
  it('allows a local, single-file, non-synthetic path', () => {
    expect(
      canOpenAiVaultSessionLogInQuirky({
        agent: 'claude',
        filePath: '/home/user/.claude/sessions/log.jsonl',
        executionHostId: 'local'
      })
    ).toBe(true)
  })

  it('opens the conversation file a metadata locator names, and nothing for storage databases', () => {
    const local = { executionHostId: 'local' as const }
    expect(
      canOpenAiVaultSessionLogInQuirky({
        ...local,
        agent: 'grok',
        filePath: '/home/user/.grok/sessions/s1/summary.json'
      })
    ).toBe(true)
    expect(
      canOpenAiVaultSessionLogInQuirky({
        ...local,
        agent: 'kimi',
        filePath: '/home/user/.kimi/sessions/s1/state.json'
      })
    ).toBe(false)
    expect(
      canOpenAiVaultSessionLogInQuirky({
        ...local,
        agent: 'opencode',
        filePath: '/home/user/.local/share/opencode/opencode.db'
      })
    ).toBe(false)
  })

  it('withholds blank, remote, and synthetic identities', () => {
    expect(
      canOpenAiVaultSessionLogInQuirky({
        agent: 'claude',
        filePath: '   ',
        executionHostId: 'local'
      })
    ).toBe(false)
    expect(
      canOpenAiVaultSessionLogInQuirky({
        agent: 'claude',
        filePath: '/remote/.claude/log.jsonl',
        executionHostId: 'ssh:dev-box'
      })
    ).toBe(false)
    expect(
      canOpenAiVaultSessionLogInQuirky({
        agent: 'opencode',
        filePath: '/home/user/.opencode/db.sqlite#sess_1',
        executionHostId: 'local'
      })
    ).toBe(false)
  })
})

describe('revealAiVaultSessionPath', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('refuses an SSH session log instead of revealing a same-named local path', async () => {
    const openInFileManager = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('window', { api: { shell: { openInFileManager } } })

    await revealAiVaultSessionPath({ executionHostId: 'ssh:dev-box' }, '/home/ada/.codex/log.jsonl')
    expect(openInFileManager).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalled()

    await revealAiVaultSessionPath({ executionHostId: 'local' }, '/Users/ada/.codex/log.jsonl')
    expect(openInFileManager).toHaveBeenCalledWith('/Users/ada/.codex/log.jsonl', 'local')
  })
})
