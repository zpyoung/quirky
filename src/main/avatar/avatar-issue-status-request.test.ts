import { describe, expect, it } from 'vitest'
import { REMOTE_HOST, SESSION_ID, userTurn } from './avatar-gate.test-fixture'
import {
  PROJECT,
  FOLDER,
  setupIssueAction as setup,
  issueActionCalls as actionCalls
} from './avatar-issue-create.test.fixture'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'

describe('explicit issue status requests across projects', () => {
  it.each([
    [AVATAR_LOCAL_HOST_ID, PROJECT],
    [REMOTE_HOST, PROJECT],
    [AVATAR_LOCAL_HOST_ID, FOLDER],
    [REMOTE_HOST, FOLDER]
  ])(
    'closes two uniquely named issues from an unrelated screen on %s in %s',
    async (hostId, projectKey) => {
      const text = 'Close WRK5-2 and WRK5-4, both are merged'
      const { harness, call, saved, issues } = setup(hostId, projectKey, text)
      harness.session.turn = userTurn(text, { screenWorktreeId: 'repo-web::/work/web' })
      harness.floor.outcome = 'declined'
      issues.set(projectKey, new Set(['WRK5-2', 'WRK5-4']))
      for (const id of ['WRK5-2', 'WRK5-4']) {
        const update = {
          ...call,
          args: { ...call.args, name: 'update', input: { id, status: 'done', ifRevision: 1 } }
        }
        const checked = await harness.gate.invoke(SESSION_ID, {
          verb: 'avatar.check',
          args: update
        })
        expect(checked.result).toMatchObject({ outcome: 'would-run', reasons: [] })
        expect(saved).toHaveLength(id === 'WRK5-2' ? 0 : 1)
        await harness.gate.invoke(SESSION_ID, update)
      }
      expect(saved).toEqual(
        ['WRK5-2', 'WRK5-4'].map((id) => ({
          id: 'update',
          input: { id, status: 'done', ifRevision: 1, target: { project: projectKey } }
        }))
      )
      expect(harness.floor.holds).toEqual([])
      expect(actionCalls(harness).every((entry) => entry.hostId === hostId)).toBe(true)
    }
  )

  it.each(['duplicate', 'unavailable', 'malformed', 'different-id', 'missing', 'undeclared-read'])(
    'keeps approval when a named issue lookup is %s',
    async (mode) => {
      const { harness, call, saved, issues, show, plugin } = setup(
        AVATAR_LOCAL_HOST_ID,
        PROJECT,
        'Close WRK5-2 and WRK5-4, both are merged'
      )
      issues.set(PROJECT, new Set(['WRK5-2', 'WRK5-4']))
      if (mode === 'duplicate') {
        issues.set(FOLDER, new Set(['WRK5-2']))
      } else if (mode === 'unavailable') {
        show.mockRejectedValueOnce(new Error('offline'))
      } else if (mode === 'malformed') {
        show.mockResolvedValueOnce({ ok: true })
      } else if (mode === 'different-id') {
        show.mockResolvedValueOnce({ ok: true, value: { issue: { id: 'WRK5-99' } } })
      } else if (mode === 'missing') {
        issues.clear()
      } else {
        plugin.manifest.contributes.avatarReadActions = ['list']
      }
      harness.floor.outcome = 'declined'
      await expect(
        harness.gate.invoke(SESSION_ID, {
          ...call,
          args: {
            ...call.args,
            name: 'update',
            input: { id: 'WRK5-2', status: 'done', ifRevision: 1 }
          }
        })
      ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
      expect(saved).toEqual([])
      expect(harness.floor.holds[0]?.summary).toBe(
        'Edit issue WRK5-2 to done (Quirky couldn’t read this issue’s title or status) in workday-billing'
      )
    }
  )

  it.each(
    ['repo.list', 'project.list', 'worktree.list', 'folderWorkspace.list'].flatMap((method) =>
      ['failed', 'malformed'].map((mode) => [method, mode])
    )
  )('keeps approval when the %s destination catalog is %s', async (method, mode) => {
    const projectKey = method === 'project.list' ? FOLDER : PROJECT
    const { harness, call, saved, issues } = setup(AVATAR_LOCAL_HOST_ID, projectKey, 'Close WRK5-2')
    issues.set(projectKey, new Set(['WRK5-2']))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, method, () => {
      if (mode === 'failed') {
        throw new Error('offline')
      }
      return { ok: true }
    })
    harness.floor.outcome = 'declined'
    await expect(
      harness.gate.invoke(SESSION_ID, {
        ...call,
        args: {
          ...call.args,
          name: 'update',
          input: { id: 'WRK5-2', status: 'done', ifRevision: 1 }
        }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(saved).toEqual([])
  })

  it('does not borrow a uniquely named issue from a different folder destination', async () => {
    const { harness, call, saved, issues } = setup(
      AVATAR_LOCAL_HOST_ID,
      PROJECT,
      'Close WRK5-2 in Notes'
    )
    issues.set(PROJECT, new Set(['WRK5-2']))
    harness.floor.outcome = 'declined'
    await expect(
      harness.gate.invoke(SESSION_ID, {
        ...call,
        args: {
          ...call.args,
          name: 'update',
          input: { id: 'WRK5-2', status: 'done', ifRevision: 1 }
        }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(saved).toEqual([])
  })

  it.each([
    'Close WRK-5 but leave WRK-6 open',
    'Close WRK-5, keep WRK-6',
    'Close everything except WRK-6',
    'Close WRK-6 if checks pass',
    'Mark WRK-6 canceled'
  ])(
    'does not bypass exclusions or status limits for a unique cross-project issue: %s',
    async (text) => {
      const { harness, call, saved, issues } = setup(AVATAR_LOCAL_HOST_ID, PROJECT, text)
      issues.set(PROJECT, new Set(['WRK-5', 'WRK-6']))
      harness.floor.outcome = 'declined'
      await expect(
        harness.gate.invoke(SESSION_ID, {
          ...call,
          args: {
            ...call.args,
            name: 'update',
            input: { id: 'WRK-6', status: 'done', ifRevision: 1 }
          }
        })
      ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
      expect(saved).toEqual([])
    }
  )
})

describe('the card for an issue edit the person did not ask for', () => {
  const cancel = { id: 'WRK4-34', ifRevision: 1, status: 'canceled', cancelReason: 'already_fixed' }

  async function heldCard(read: 'found' | 'unavailable' | 'missing') {
    const { harness, call, saved, show } = setup(AVATAR_LOCAL_HOST_ID, PROJECT, 'Look at web-app')
    if (read === 'found') {
      // the title is a stand-in: the evidence card never showed one
      show.mockResolvedValue({
        ok: true,
        value: { issue: { id: 'WRK4-34', title: 'Pin a chat message', status: 'todo' } }
      })
    } else if (read === 'unavailable') {
      show.mockRejectedValue(new Error('offline'))
    }
    harness.floor.outcome = 'declined'
    await expect(
      harness.gate.invoke(SESSION_ID, {
        ...call,
        args: { ...call.args, name: 'update', input: cancel }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(saved).toEqual([])
    expect(harness.floor.holds).toHaveLength(1)
    return harness.floor.holds[0]
  }

  it('names the issue by the title and status its host reads, and gives the reason in words', async () => {
    const card = await heldCard('found')
    expect(card?.summary).toBe(
      'Edit issue WRK4-34 “Pin a chat message” from todo to canceled (it’s already fixed) in workday-billing'
    )
    expect(card?.actionDetails).toEqual([
      'id: WRK4-34',
      'ifRevision: 1',
      'status: canceled',
      'cancelReason: already_fixed'
    ])
  })

  it.each(['unavailable', 'missing'] as const)(
    'says on the card when the host lookup is %s',
    async (read) => {
      const card = await heldCard(read)
      expect(card?.summary).toBe(
        'Edit issue WRK4-34 to canceled (it’s already fixed; Quirky couldn’t read this issue’s title or status) in workday-billing'
      )
    }
  )
})
