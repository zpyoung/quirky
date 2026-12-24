import { afterEach, describe, expect, it } from 'vitest'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import {
  BILLING_WORKTREE,
  FOLDER_WORKTREE,
  SESSION_ID,
  REMOTE_HOST,
  createGateHarness,
  userTurn
} from './avatar-gate.test-fixture'

const opened: ReturnType<typeof createGateHarness>[] = []
afterEach(() => {
  for (const harness of opened.splice(0)) {
    harness.stores.database.close()
  }
})

function setup(hostId: string = AVATAR_LOCAL_HOST_ID, worktreeId = BILLING_WORKTREE) {
  const harness = createGateHarness(userTurn('Remove the billing worktree'))
  opened.push(harness)
  harness.destructive.add('worktree.rm')
  const invoke = () =>
    harness.gate.invoke(SESSION_ID, {
      verb: 'worktree.rm',
      args: { worktree: worktreeId },
      ...(hostId === AVATAR_LOCAL_HOST_ID ? {} : { host: hostId })
    })
  return { harness, invoke }
}

function scan(files: unknown) {
  return {
    candidates: [
      {
        worktreeId: BILLING_WORKTREE,
        executionHostId: AVATAR_LOCAL_HOST_ID,
        localContext: { diffCommentCount: 2 },
        git: { atRiskLocalFiles: files }
      }
    ]
  }
}

describe('avatar single-worktree file-loss review', () => {
  it.each([AVATAR_LOCAL_HOST_ID, REMOTE_HOST])(
    'names ignored notes on %s before removal',
    async (hostId) => {
      const { harness, invoke } = setup(hostId)
      harness.rpc.on(hostId, 'workspaceCleanup.scan', () =>
        scan({
          count: 2,
          paths: ['.memsearch/', '.env'],
          complete: true
        })
      )
      harness.floor.whileHeld = () => {
        expect(harness.rpc.mutations()).toEqual([])
        const display = harness.floor.holds[0]?.verified?.display.join('\n')
        expect(display).toContain('.memsearch/')
        expect(display).toContain('.env')
        expect(display).toContain('would be lost')
        expect(display).toContain('2 review notes will be discarded with this workspace.')
      }
      await invoke()
      expect(harness.rpc.mutations().map((call) => call.method)).toEqual(['worktree.rm'])
    }
  )

  it.each([null, { count: 0, complete: false }])(
    'shows an unreadable or incomplete check: %j',
    async (files) => {
      const { harness, invoke } = setup()
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'workspaceCleanup.scan', () => scan(files))
      await invoke()
      const display = harness.floor.holds[0]?.verified?.display.join('\n')
      expect(display).toContain('Could not')
      expect(display).toMatch(/files.*may.*lost/)
    }
  )

  it('does not warn of file loss when removing only a folder workspace registration', async () => {
    const { harness, invoke } = setup(AVATAR_LOCAL_HOST_ID, FOLDER_WORKTREE)
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'workspaceCleanup.scan', () => ({
      candidates: [
        {
          worktreeId: FOLDER_WORKTREE,
          executionHostId: AVATAR_LOCAL_HOST_ID,
          blockers: ['folder-repo'],
          localContext: { diffCommentCount: 1 },
          git: { atRiskLocalFiles: null }
        }
      ]
    }))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'git.status', () => {
      throw new Error('Not a Git checkout')
    })
    await invoke()
    const card = harness.floor.holds[0]
    expect(card?.reasons).not.toContain('irreversible')
    expect(card?.verified?.display.join('\n')).not.toContain('may be lost')
    expect(card?.verified?.display.join('\n')).toContain('does not delete files on disk')
    expect(card?.verified?.display.join('\n')).toContain(
      '1 review note will be discarded with this workspace.'
    )
  })

  it('does not let a merged-removal rule waive ignored-file loss', async () => {
    const { harness, invoke } = setup()
    harness.stores.rules.add(
      {
        text: 'Remove merged billing worktrees',
        kind: 'action',
        action: { verb: 'worktree.rm', effect: 'allowFloor', condition: 'merged' },
        scope: { kind: 'repo', id: 'repo-billing' }
      },
      'user'
    )
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.ps', () => ({
      worktrees: [{ worktreeId: BILLING_WORKTREE, linkedPR: { state: 'merged' } }]
    }))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'workspaceCleanup.scan', () =>
      scan({
        count: 1,
        paths: ['.memsearch/'],
        complete: true
      })
    )
    await invoke()
    expect(harness.floor.holds[0]?.reasons).toContain('irreversible')
  })

  it('refuses when an ignored file appears after the user saw the card', async () => {
    const { harness, invoke } = setup()
    let changed = false
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'workspaceCleanup.scan', () =>
      scan({
        count: changed ? 1 : 0,
        paths: changed ? ['.memsearch/'] : [],
        complete: true
      })
    )
    harness.floor.whileHeld = () => {
      changed = true
    }
    await expect(invoke()).rejects.toMatchObject({ code: 'avatar_state_changed' })
    expect(harness.rpc.mutations()).toEqual([])
  })
})
