import { dirname, join } from 'node:path'
import {
  existsSync,
  linkSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const homes = vi.hoisted(() => ({ original: '', selected: '', system: '' }))
vi.mock('electron', () => ({ app: { getPath: () => homes.system } }))
vi.mock('./main-process-state', () => ({
  mainProcessState: {
    codexRuntimeHome: {
      isHostSystemDefaultRealHomeSelected: () => false,
      getHostCodexHomePathsForSessionDiscovery: () => [homes.original, homes.selected],
      resolveSelectedHostAccountCodexHomePathForResume: () => homes.selected || null
    },
    store: { getSettings: () => ({}) }
  }
}))
vi.mock('../codex/hook-service', () => ({
  codexHookService: {
    installForLaunchPrep: vi.fn(),
    refreshRuntimeUserHooksForLaunchPrep: vi.fn()
  }
}))
vi.mock('../codex/codex-hook-reconcile', () => ({ reconcileCodexHooksForLaunch: vi.fn() }))
vi.mock('../codex/codex-home-paths', () => ({
  getCodexSessionBackfillStateDirPath: () => join(homes.system, 'backfill'),
  getSystemCodexHomePath: () => homes.system,
  getQuirkyManagedCodexHomePath: () => join(homes.system, 'legacy')
}))
vi.mock('../codex/codex-config-mirror', () => ({ ensureCodexDaemonSocketGuard: vi.fn() }))

import { prepareCodexSessionResumeForLaunch } from './codex-session-resume-launch'

let root: string
let transcriptPath: string
const sessionId = 'abcdef00-1234-4321-9999-cafecafecafe'
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'quirky-account-restart-'))
  homes.original = join(root, 'codex-accounts', 'old', 'home')
  homes.selected = join(root, 'codex-accounts', 'new', 'home')
  homes.system = join(root, 'system')
  const relativePath = join('sessions', '2026', '10', '05', `rollout-${sessionId}.jsonl`)
  transcriptPath = join(homes.original, relativePath)
  const bridged = join(homes.selected, relativePath)
  mkdirSync(dirname(transcriptPath), { recursive: true })
  mkdirSync(dirname(bridged), { recursive: true })
  writeFileSync(transcriptPath, '{"type":"session_meta"}\n')
  linkSync(transcriptPath, bridged)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('resumes an explicit account restart in the selected home using the bridged transcript', async () => {
  const result = await prepareCodexSessionResumeForLaunch({
    providerSession: { key: 'session_id', id: sessionId, transcriptPath },
    target: { runtime: 'host' },
    useSelectedAccount: true
  })
  expect(result).toMatchObject({ outcome: 'resume', codexHomePath: homes.selected })
})

it('keeps ordinary automatic restores pinned to their original account', async () => {
  const result = await prepareCodexSessionResumeForLaunch({
    providerSession: { key: 'session_id', id: sessionId, transcriptPath },
    target: { runtime: 'host' }
  })
  expect(result).toMatchObject({ outcome: 'resume', codexHomePath: homes.original })
})

it('materializes a rollout when the account bridge has not caught up', async () => {
  rmSync(join(homes.selected, 'sessions'), { recursive: true })
  const result = await prepareCodexSessionResumeForLaunch({
    providerSession: { key: 'session_id', id: sessionId, transcriptPath },
    target: { runtime: 'host' },
    useSelectedAccount: true
  })
  expect(result).toMatchObject({ codexHomePath: homes.selected })
  expect(readFileSync(transcriptPath.replace(homes.original, homes.selected), 'utf8')).toBe(
    readFileSync(transcriptPath, 'utf8')
  )
})

it('refuses a conflicting target rollout instead of restarting the old account', async () => {
  const target = transcriptPath.replace(homes.original, homes.selected)
  rmSync(target)
  writeFileSync(target, 'another session')
  await expect(
    prepareCodexSessionResumeForLaunch({
      providerSession: { key: 'session_id', id: sessionId, transcriptPath },
      target: { runtime: 'host' },
      useSelectedAccount: true
    })
  ).rejects.toThrow('different rollout')
  expect(readFileSync(target, 'utf8')).toBe('another session')
})

it('uses the system home when an explicit restart follows deselection', async () => {
  homes.selected = ''
  const result = await prepareCodexSessionResumeForLaunch({
    providerSession: { key: 'session_id', id: sessionId, transcriptPath },
    target: { runtime: 'host' },
    useSelectedAccount: true
  })
  expect(result).toMatchObject({ codexHomePath: homes.system })
})

describe('a fork whose rollout holds only its own records', () => {
  const parentId = '019a1111-1111-7111-8111-111111111111'
  const grandparentId = '019a2222-2222-7222-8222-222222222222'
  const parentName = `rollout-2026-10-04T10-00-00-${parentId}.jsonl`
  const grandparentName = `rollout-2026-10-03T10-00-00-${grandparentId}.jsonl`
  const grandparentRollout = join('sessions', '2026', '10', '03', grandparentName)

  const meta = (id: string, inheritsFrom?: string) =>
    `${JSON.stringify({
      type: 'session_meta',
      payload: {
        id,
        ...(inheritsFrom
          ? { history_base: { thread_id: inheritsFrom, end_ordinal_exclusive: 1 } }
          : {})
      }
    })}\n`

  function write(home: string, path: string, content: string): void {
    mkdirSync(dirname(join(home, path)), { recursive: true })
    writeFileSync(join(home, path), content)
  }

  function restartOnSelectedAccount() {
    return prepareCodexSessionResumeForLaunch({
      providerSession: { key: 'session_id', id: sessionId, transcriptPath },
      target: { runtime: 'host' },
      useSelectedAccount: true
    })
  }

  beforeEach(() => {
    rmSync(join(homes.selected, 'sessions'), { recursive: true })
    writeFileSync(transcriptPath, meta(sessionId, parentId))
  })

  it.each([
    ['live', join('sessions', '2026', '10', '04', parentName)],
    ['archived', join('archived_sessions', parentName)]
  ])('moves its %s parent, and what that inherits, with it', async (_state, parentRollout) => {
    write(homes.original, parentRollout, meta(parentId, grandparentId))
    write(homes.original, grandparentRollout, meta(grandparentId))

    expect(await restartOnSelectedAccount()).toMatchObject({ codexHomePath: homes.selected })
    expect(readFileSync(join(homes.selected, parentRollout), 'utf8')).toBe(
      meta(parentId, grandparentId)
    )
    expect(readFileSync(join(homes.selected, grandparentRollout), 'utf8')).toBe(meta(grandparentId))
    expect(readFileSync(transcriptPath.replace(homes.original, homes.selected), 'utf8')).toBe(
      meta(sessionId, parentId)
    )
  })

  it('moves a reverted parent, which the fork names by rollout ID', async () => {
    const rolloutId = '019a3333-3333-7333-8333-333333333333'
    const day = join('sessions', '2026', '10', '04')
    const reverted = join(day, `rollout-2026-10-04T11-00-00-${parentId}_${rolloutId}.jsonl`)
    const original = join(day, parentName)
    writeFileSync(transcriptPath, meta(sessionId, rolloutId))
    write(homes.original, reverted, meta(parentId, parentId))
    write(homes.original, original, meta(parentId))

    expect(await restartOnSelectedAccount()).toMatchObject({ codexHomePath: homes.selected })
    expect(readFileSync(join(homes.selected, reverted), 'utf8')).toBe(meta(parentId, parentId))
    expect(readFileSync(join(homes.selected, original), 'utf8')).toBe(meta(parentId))
  })

  it('accepts an identical copy of the parent in the selected home', async () => {
    const parentRollout = join('sessions', '2026', '10', '04', parentName)
    write(homes.original, parentRollout, meta(parentId))
    write(homes.selected, parentRollout, meta(parentId))
    expect(await restartOnSelectedAccount()).toMatchObject({ codexHomePath: homes.selected })
  })

  it('refuses the restart, leaving no fork behind, when its parent is in neither home', async () => {
    await expect(restartOnSelectedAccount()).rejects.toThrow('could not be found')
    expect(existsSync(transcriptPath.replace(homes.original, homes.selected))).toBe(false)
  })
})
