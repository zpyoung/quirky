import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AskDb } from '../fork-ask-question-tool/ask-db'
import { AskRegistry } from '../fork-ask-question-tool/ask-registry'
import { holdForYou, type AvatarFloorHoldInput } from './avatar-floor-hold'

const input: AvatarFloorHoldInput = {
  sessionId: 'avatar-session',
  reasons: ['destructive'],
  summary: 'Remove the sound effects worktree',
  commands: [],
  prompts: [],
  originalText: null,
  worktreeId: 'folder-workspace'
}

describe('avatar confirmation outcomes', () => {
  let db: AskDb
  let registry: AskRegistry

  beforeEach(() => {
    db = new AskDb(':memory:')
    registry = new AskRegistry(db)
  })
  afterEach(() => db.close())

  it.each([
    ['Yes', true, 'approved'],
    ['No', false, 'declined'],
    ['Cancel', null, 'cancelled']
  ] as const)(
    'distinguishes %s from the other confirmation outcomes',
    async (_label, value, outcome) => {
      const held = holdForYou(registry, input)
      const [row] = db.listPending()
      if (!row) {
        throw new Error('The floor did not register its confirmation')
      }
      if (value === null) {
        registry.cancel(row.ask_id, 'user')
      } else {
        registry.answer(row.ask_id, { allow: { value, source: 'input' } }, [])
      }

      await expect(held).resolves.toBe(outcome)
      expect(db.listPending()).toEqual([])
    }
  )
})
