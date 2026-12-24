import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AVATAR_FLOOR_HOLD_TIMEOUT_MS } from '../../shared/avatar/avatar-types'
import { countNeedsYou } from '../../shared/needs-you/needs-you-types'
import {
  CLEANUP_CANDIDATES,
  CLEANUP_SUMMARY
} from '../../shared/avatar/avatar-cleanup-round22.test-fixture'
import { AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE } from '../../shared/avatar/avatar-agent-contract'
import { avatarWorktreeBatchDisplay } from '../../shared/avatar/avatar-worktree-batch-display'
import { avatarWorktreeRemovalBlocker } from '../../shared/avatar/avatar-worktree-removal'
import { AskDb } from '../fork-ask-question-tool/ask-db'
import { AskRegistry } from '../fork-ask-question-tool/ask-registry'
import { holdForYou, type AvatarFloorHoldInput } from './avatar-floor-hold'
import { setNeedsYouLedger, type NeedsYouLedger } from '../needs-you/needs-you-ledger'
import { trackApprovalAsks } from '../needs-you/sources/approval'
import { sourceTestLedger } from '../needs-you/sources/source-test-ledger.test-fixture'

const input: AvatarFloorHoldInput = {
  sessionId: 'avatar-session',
  reasons: ['destructive'],
  summary: 'Remove the sound effects worktree',
  commands: [],
  prompts: [],
  originalText: null,
  worktreeId: 'folder-workspace'
}

describe.each<Partial<AvatarFloorHoldInput>>([
  {},
  { verified: { display: ['Remove the sound effects worktree'] } },
  { botName: 'Shepherd' },
  { botName: 'Shepherd', verified: { display: ['Remove the sound effects worktree'] } }
])('avatar confirmation outcomes (%j)', (extra) => {
  let db: AskDb
  let registry: AskRegistry
  let ledger: NeedsYouLedger
  let dispose: () => void
  let stop: () => void
  const holdInput = { ...input, ...extra }

  beforeEach(() => {
    vi.useFakeTimers()
    db = new AskDb(':memory:')
    registry = new AskRegistry(db)
    const host = sourceTestLedger()
    ledger = host.ledger
    dispose = host.dispose
    setNeedsYouLedger(ledger)
    stop = trackApprovalAsks(registry, (askId) => db.getAsk(askId)?.request_id ?? null)
  })
  afterEach(() => {
    stop()
    setNeedsYouLedger(null)
    dispose()
    db.close()
    vi.useRealTimers()
  })

  it('shows the complete round 22 cleanup before a long agent report in Needs you and the ask', async () => {
    let question = ''
    const stopCapture = registry.onAskChanged((event) => {
      question = event.spec?.questions[0]?.question ?? question
    })
    const kept = CLEANUP_CANDIDATES.slice(23).map((candidate) => ({
      worktree: candidate.worktreeId,
      reason: avatarWorktreeRemovalBlocker(candidate) ?? undefined
    }))
    const display = avatarWorktreeBatchDisplay(
      'local',
      CLEANUP_CANDIDATES,
      CLEANUP_CANDIDATES.slice(0, 23),
      kept
    ).join('\n')
    const held = holdForYou(registry, {
      ...input,
      summary: CLEANUP_SUMMARY,
      verified: { display: [display] },
      originalText: CLEANUP_CANDIDATES.map((candidate) => candidate.path).join('\n')
    })
    try {
      const [row] = db.listPending()
      if (!row) {
        throw new Error('The floor did not register its confirmation')
      }
      const [item] = ledger.snapshot()
      expect(question).toContain(display)
      expect(question.endsWith(AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE)).toBe(true)
      expect(item?.context).toContain(display)
      expect(item?.context).not.toContain(AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE)
      expect(item?.context?.indexOf('Checked as merged')).toBeLessThan(
        item?.context?.indexOf('What led to this') ?? -1
      )
      registry.answer(row.ask_id, { allow: { value: false, source: 'input' } }, [])
      await expect(held).resolves.toBe('declined')
    } finally {
      stopCapture()
    }
  })

  it.each([
    ['Yes', true, 'approved'],
    ['No', false, 'declined'],
    ['Cancel', null, 'cancelled']
  ] as const)(
    'distinguishes %s from the other confirmation outcomes',
    async (_label, value, outcome) => {
      const held = holdForYou(registry, holdInput)
      const [row] = db.listPending()
      if (!row) {
        throw new Error('The floor did not register its confirmation')
      }
      expect(countNeedsYou(ledger.snapshot())).toBe(1)
      expect(ledger.snapshot()).toMatchObject([
        {
          kind: 'approval',
          source: { id: row.ask_id, worktreeId: 'folder-workspace' },
          origin: { agentLabel: extra.botName ?? 'The avatar' }
        }
      ])
      if (value === null) {
        registry.cancel(row.ask_id, 'user')
      } else {
        registry.answer(row.ask_id, { allow: { value, source: 'input' } }, [])
      }

      await expect(held).resolves.toBe(outcome)
      expect(db.listPending()).toEqual([])
      expect(ledger.snapshot()).toEqual([])
      expect(ledger.recent(Date.now())[0]?.resolution).toMatchObject({
        by: 'you',
        reason: 'answered',
        answerLabel: value === true ? 'Approved' : 'Rejected'
      })
    }
  )

  it('removes a confirmation from the count when it times out', async () => {
    const held = holdForYou(registry, holdInput)
    expect(countNeedsYou(ledger.snapshot())).toBe(1)

    await vi.advanceTimersByTimeAsync(AVATAR_FLOOR_HOLD_TIMEOUT_MS)

    await expect(held).resolves.toBe('timed-out')
    expect(ledger.snapshot()).toEqual([])
  })
})
