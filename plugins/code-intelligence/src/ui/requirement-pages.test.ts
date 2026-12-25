import { expect, it } from 'vitest'
import { readPage } from './requirement-pages.js'

const NEWEST = {
  objectiveId: 'newest',
  workspaceId: 'worktree:w1',
  status: 'approved',
  ended: false
}
const ASKED = { workspaceId: 'worktree:w1', show: 'all', index: null, comparison: null, wanted: 0 }

/** A project with more objectives than are read, of which the host still names only the newest. */
const read = async (command: string, { of }: { of?: { objectiveId: string } }) => {
  if (command === 'explorer.requirements') {
    return { status: 'ok', objectives: [NEWEST], cursor: 'older', complete: true }
  }
  return of?.objectiveId === 'newest'
    ? {
        status: 'ok',
        obligations: [],
        cursor: null,
        generation: null,
        limits: [],
        verification: { asOfMs: null }
      }
    : { status: 'unavailable', reason: 'offline' }
}

it('goes back to a listed objective once the older one is gone', async () => {
  const page = await readPage(read, { ...ASKED, chosen: 'gone', sought: null }, async () => true)
  expect(page).toMatchObject({ chosen: 'newest', gap: null })
  expect(page?.objectives.map(({ objectiveId }) => objectiveId)).not.toContain('gone')
})
