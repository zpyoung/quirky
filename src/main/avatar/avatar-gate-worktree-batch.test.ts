import { afterEach, describe, expect, it } from 'vitest'
import type { AvatarWorktreeRemovalCandidate } from '../../shared/avatar/avatar-worktree-removal'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError } from './avatar-rpc-port'
import {
  BILLING_WORKTREE,
  WEB_WORKTREE,
  SESSION_ID,
  REMOTE_HOST,
  createGateHarness,
  userTurn
} from './avatar-gate.test-fixture'

function candidate(worktreeId: string): AvatarWorktreeRemovalCandidate {
  return {
    worktreeId,
    repoId: worktreeId.split('::')[0] ?? '',
    repoName: 'Runewright',
    displayName: worktreeId === BILLING_WORKTREE ? 'Finished billing' : 'Finished web',
    branch: 'finished',
    path: worktreeId.split('::')[1] ?? '',
    executionHostId: AVATAR_LOCAL_HOST_ID,
    removalSafetyChecked: true,
    fingerprint: `finished|head-${worktreeId}|clean`,
    blockers: [],
    localContext: { diffCommentCount: 0 },
    git: {
      clean: true,
      checkedAt: 100,
      merge: { headInDefaultBranch: true },
      atRiskLocalFiles: { count: 0, complete: true }
    }
  }
}

const opened: ReturnType<typeof createGateHarness>[] = []
afterEach(() => {
  for (const harness of opened.splice(0)) {
    harness.stores.database.close()
  }
})

function setup(hostId = AVATAR_LOCAL_HOST_ID) {
  const harness = createGateHarness(userTurn('Remove the finished worktrees'))
  opened.push(harness)
  const candidates = [candidate(BILLING_WORKTREE), candidate(WEB_WORKTREE)]
  harness.destructive.add('worktree.rm')
  harness.rpc.on(hostId, 'worktree.show', (params) => {
    const selector =
      typeof params === 'object' && params !== null && 'worktree' in params
        ? String(params.worktree).replace(/^id:/, '')
        : ''
    const row = candidates.find((row) => row.worktreeId === selector)
    if (!row) {
      throw new Error('No such worktree')
    }
    return { worktree: { id: row.worktreeId, repoId: row.repoId, displayName: row.displayName } }
  })
  harness.rpc.on(hostId, 'workspaceCleanup.scan', () => ({ candidates }))
  harness.rpc.on(hostId, 'worktree.rm', () => ({ removed: true }))
  const invoke = (worktrees = [BILLING_WORKTREE, WEB_WORKTREE], signal?: AbortSignal) =>
    harness.gate.invoke(
      SESSION_ID,
      {
        verb: 'worktree.rmBatch',
        args: { worktrees },
        ...(hostId === AVATAR_LOCAL_HOST_ID ? {} : { host: hostId })
      },
      signal
    )
  return { harness, candidates, invoke }
}

function removals(harness: ReturnType<typeof createGateHarness>) {
  return harness.rpc.calls.filter((call) => call.method === 'worktree.rm')
}

describe('avatar worktree batch removal', () => {
  it.each([AVATAR_LOCAL_HOST_ID, REMOTE_HOST])(
    'holds once for exact named worktrees on %s',
    async (hostId) => {
      const { harness, invoke } = setup(hostId)
      const result = await invoke([BILLING_WORKTREE, WEB_WORKTREE, BILLING_WORKTREE])
      expect(harness.floor.holds).toHaveLength(1)
      const display = harness.floor.holds[0]?.verified?.display.join('\n')
      expect(display).toContain('Finished billing')
      expect(display).toContain('Finished web')
      expect(display).toContain(BILLING_WORKTREE)
      expect(display).toContain(WEB_WORKTREE)
      expect(display).toContain('Ignored build output and logs are deleted without being listed.')
      expect(result.result).toMatchObject({
        rows: [
          { worktree: BILLING_WORKTREE, outcome: 'removed' },
          { worktree: WEB_WORKTREE, outcome: 'removed' }
        ]
      })
      expect(removals(harness)).toHaveLength(2)
      for (const call of removals(harness)) {
        expect(call).toMatchObject({
          hostId,
          params: {
            hostId: AVATAR_LOCAL_HOST_ID,
            waitForBackgroundRemoval: true,
            cleanupFingerprint: expect.any(String)
          }
        })
        expect(call.params).not.toHaveProperty('force')
      }
    }
  )

  it.each(['declined', 'cancelled', 'timed-out'] as const)(
    'removes nothing when %s',
    async (outcome) => {
      const { harness, invoke } = setup()
      harness.floor.outcome = outcome
      await expect(invoke()).rejects.toMatchObject({
        code: expect.stringContaining('avatar_floor_')
      })
      expect(removals(harness)).toHaveLength(0)
    }
  )

  it('lists unsafe worktrees and their reasons on the card before approving the safe ones', async () => {
    const { harness, candidates, invoke } = setup()
    candidates[0]!.git.clean = false
    candidates[0]!.blockers = ['dirty-files']
    const result = await invoke()
    expect(result.result).toMatchObject({
      rows: expect.arrayContaining([
        {
          worktree: BILLING_WORKTREE,
          outcome: 'kept',
          reason: 'It has uncommitted changes or untracked files'
        },
        { worktree: WEB_WORKTREE, outcome: 'removed' }
      ])
    })
    const display = harness.floor.holds[0]?.verified?.display.join('\n')
    expect(display).toContain('Keeping 1 worktree')
    expect(display).toContain('Finished billing')
    expect(display).toContain(BILLING_WORKTREE)
    expect(display).toContain('uncommitted changes or untracked files')
    expect(removals(harness)).toHaveLength(1)
  })

  it('keeps a worktree whose pull request state could not be checked and says so on the card', async () => {
    const { harness, candidates, invoke } = setup()
    candidates[0]!.blockers = ['pr-state-unknown']
    const result = await invoke()
    expect(result.result).toMatchObject({
      rows: expect.arrayContaining([
        {
          worktree: BILLING_WORKTREE,
          outcome: 'kept',
          reason: 'Could not check whether its pull request is still open'
        },
        { worktree: WEB_WORKTREE, outcome: 'removed' }
      ])
    })
    const display = harness.floor.holds[0]?.verified?.display.join('\n') ?? ''
    const kept = display.split('Keeping 1 worktree')[1] ?? ''
    expect(kept).toContain(BILLING_WORKTREE)
    expect(kept).toContain('Could not check whether its pull request is still open')
    expect(display).not.toContain('does not understand')
    expect(removals(harness).map((call) => call.params)).toEqual([
      expect.objectContaining({ worktree: `id:${WEB_WORKTREE}` })
    ])
  })

  it('keeps a merged worktree with the owner’s review notes and names it on the card', async () => {
    const { harness, candidates, invoke } = setup()
    candidates[0]!.localContext = { diffCommentCount: 2 }
    const result = await invoke()
    expect(result.result).toMatchObject({
      rows: expect.arrayContaining([
        {
          worktree: BILLING_WORKTREE,
          outcome: 'kept',
          reason: 'It holds 2 review notes you left on this worktree'
        }
      ])
    })
    const display = harness.floor.holds[0]?.verified?.display.join('\n') ?? ''
    expect(display.split('Keeping 1 worktree')[1]).toContain('Finished billing')
    expect(display).toContain('2 review notes you left')
    expect(removals(harness).map((call) => call.params)).toEqual([
      expect.objectContaining({ worktree: `id:${WEB_WORKTREE}` })
    ])
  })

  it('names ignored notes and an incomplete file check among worktrees staying untouched', async () => {
    const { harness, candidates, invoke } = setup()
    candidates[0]!.blockers = ['ignored-files']
    candidates[0]!.git.atRiskLocalFiles = {
      count: 1,
      paths: ['.memsearch/'],
      complete: false
    }
    harness.floor.whileHeld = () => {
      expect(removals(harness)).toHaveLength(0)
      expect(harness.floor.holds[0]?.verified?.display.at(-1)).toBe(
        `Runewright / Finished billing\n${BILLING_WORKTREE}\nIt may hold local files that Git does not save\nLocal files Git does not save would be lost:\n  .memsearch/\nCould not finish checking local files Git ignores; more files may be lost.`
      )
    }
    await invoke()
    expect(removals(harness).map((call) => call.params)).toEqual([
      expect.objectContaining({ worktree: `id:${WEB_WORKTREE}` })
    ])
  })

  it('lists unverifiable targets in the kept section without approving their removal', async () => {
    const { harness, candidates, invoke } = setup()
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'workspaceCleanup.scan', () => ({
      candidates: candidates.slice(0, 1)
    }))
    await invoke()
    const display = harness.floor.holds[0]?.verified?.display.join('\n') ?? ''
    const [approved, kept] = display.split('Keeping 1 worktree')
    expect(approved).not.toContain(WEB_WORKTREE)
    expect(kept).toContain(WEB_WORKTREE)
    expect(kept).toContain(
      'Quirky could not check whether this one is safe to remove, so it stays.'
    )
    expect(removals(harness)).toHaveLength(1)
  })

  it('fails closed on older hosts that cannot supply removal evidence', async () => {
    const { harness, invoke } = setup()
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'workspaceCleanup.scan', () => ({
      candidates: [{ ...candidate(BILLING_WORKTREE), removalSafetyChecked: undefined }]
    }))
    const result = await invoke()
    expect(result.result).toMatchObject({
      rows: [
        { worktree: BILLING_WORKTREE, outcome: 'kept' },
        { worktree: WEB_WORKTREE, outcome: 'kept' }
      ]
    })
    expect(harness.floor.holds).toHaveLength(0)
    expect(removals(harness)).toHaveLength(0)
  })

  it('rechecks action rules after approval and keeps a newly refused target', async () => {
    const { harness, invoke } = setup()
    harness.floor.whileHeld = () => {
      const rule = harness.stores.rules.add(
        {
          text: 'Keep billing',
          kind: 'action',
          action: { verb: 'worktree.rm', effect: 'refuse' },
          scope: { kind: 'repo', id: 'repo-billing' }
        },
        'user'
      )
      harness.stores.rules.confirm(rule.id)
    }
    const result = await invoke()
    expect(result.result).toMatchObject({
      rows: [
        { worktree: BILLING_WORKTREE, outcome: 'kept', reason: expect.stringContaining('changed') },
        { worktree: WEB_WORKTREE, outcome: 'removed' }
      ]
    })
    expect(removals(harness)).toHaveLength(1)
  })

  it('never widens the approved list and reports an owner-host recheck refusal', async () => {
    const { harness, candidates, invoke } = setup()
    harness.floor.whileHeld = () => {
      candidates.push(candidate('repo-extra::/work/extra'))
    }
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.rm', (params) => {
      if (
        typeof params === 'object' &&
        params !== null &&
        'worktree' in params &&
        params.worktree === `id:${BILLING_WORKTREE}`
      ) {
        throw new AvatarRpcCallError(
          'invalid_argument',
          'Worktree changed since approval; it was left alone.'
        )
      }
      return { removed: true }
    })
    const result = await invoke()
    expect(result.result).toMatchObject({
      rows: [
        { worktree: BILLING_WORKTREE, outcome: 'kept', reason: expect.stringContaining('changed') },
        { worktree: WEB_WORKTREE, outcome: 'removed' }
      ]
    })
    expect(removals(harness).map((call) => call.params)).not.toContainEqual(
      expect.objectContaining({ worktree: 'id:repo-extra::/work/extra' })
    )
    expect(harness.floor.holds).toHaveLength(1)
  })

  it('uses one card for all 28 verified worktrees', async () => {
    const { harness, candidates, invoke } = setup()
    for (let index = 2; index < 28; index += 1) {
      candidates.push(candidate(`repo-billing::/work/finished-${index}`))
    }
    const result = await invoke(candidates.map((row) => row.worktreeId))
    expect(harness.floor.holds).toHaveLength(1)
    expect(removals(harness)).toHaveLength(28)
    expect(result.result).toMatchObject({
      rows: candidates.map((row) => ({
        worktree: row.worktreeId,
        outcome: 'removed'
      }))
    })
  })

  it('rejects a late approval after the MCP request was cancelled', async () => {
    const { harness, invoke } = setup()
    const controller = new AbortController()
    harness.floor.whileHeld = () => controller.abort()
    await expect(invoke(undefined, controller.signal)).rejects.toMatchObject({
      code: 'avatar_floor_cancelled'
    })
    expect(removals(harness)).toHaveLength(0)
  })

  it('carries cancellation through to the owner-host removal request', async () => {
    const { harness, invoke } = setup()
    const controller = new AbortController()
    const original = harness.rpc.call
    let removalSignal: AbortSignal | undefined
    harness.gate.deps.rpc.call = async (host, method, params, signal) => {
      if (method === 'worktree.rm') {
        removalSignal = signal
        controller.abort()
        signal?.throwIfAborted()
      }
      return original(host, method, params, signal)
    }
    await expect(invoke(undefined, controller.signal)).rejects.toMatchObject({
      code: 'avatar_floor_cancelled'
    })
    expect(removalSignal?.aborted).toBe(true)
    expect(removals(harness)).toHaveLength(0)
  })

  it('cancels the waiting card and sends no removal when its turn ends', async () => {
    const { harness, invoke } = setup()
    harness.gate.deps.holdForYou = async (_input, signal) => {
      harness.gate.endTurn('turn-user')
      expect(signal?.aborted).toBe(true)
      return 'cancelled'
    }
    await expect(invoke()).rejects.toMatchObject({ code: 'avatar_floor_cancelled' })
    expect(removals(harness)).toHaveLength(0)
  })
})
