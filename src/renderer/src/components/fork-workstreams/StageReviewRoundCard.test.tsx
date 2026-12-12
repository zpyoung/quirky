// @vitest-environment happy-dom

import { act } from 'react'
import { fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  LedgerEntry,
  LensRoundRecord
} from '../../../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { StageRunState } from '../../../../shared/fork-workstreams/workstream-pipeline-types'
import { i18n } from '../../i18n/i18n'
import { StageReviewRoundCard } from './StageReviewRoundCard'
import {
  makeFixPacket,
  makeLedgerEntry,
  makeLens,
  makeLensState,
  makeReviewConfig,
  makeRound,
  makeStage,
  makeState,
  makeSummary,
  mountNode,
  unmountAll
} from './StageTaskGraphTestFixtures'

const lenses = [makeLens('correctness', 'Correctness', 'C'), makeLens('security', 'Security', 'S')]

function render(
  rounds: LensRoundRecord[] | null,
  ledger: LedgerEntry[],
  state: Partial<StageRunState> = {},
  roundCap = 3
): HTMLElement {
  const stage = makeStage('review', { kind: 'review', review: makeReviewConfig(lenses, roundCap) })
  const review = rounds
    ? {
        entryGate: null,
        rounds,
        gates: [],
        greenByMember: {},
        integrationHeadByMember: {},
        stageStartByMember: {}
      }
    : null
  return mountNode(
    <StageReviewRoundCard
      summary={makeSummary(stage, makeState('review', { review, ...state }))}
      workstreamId="ws-1"
      ledger={ledger}
    />
  )
}

const stageVeto = vi.fn()

beforeEach(async () => {
  vi.clearAllMocks()
  await i18n.changeLanguage('en')
})

afterEach(() => {
  Reflect.deleteProperty(window, 'api')
  unmountAll()
})

describe('StageReviewRoundCard', () => {
  it('shows round header, lens status, digest with effective severity, fix packets, and vetoes through the bridge', async () => {
    Object.defineProperty(window, 'api', {
      value: { workstreams: { stageVeto } },
      configurable: true
    })
    const container = render(
      [
        makeRound({
          round: 2,
          mode: 'closure',
          lenses: {
            correctness: makeLensState('reported'),
            security: makeLensState('running', 1)
          },
          fixPackets: [makeFixPacket('FP-1', ['C-1'])]
        })
      ],
      [
        makeLedgerEntry('C-1', 'HIGH', {
          ruling: { effectiveSeverity: 'LOW', reason: 'cosmetic only' }
        }),
        makeLedgerEntry('C-2', 'MEDIUM'),
        makeLedgerEntry('C-0', 'HIGH', {
          firstRound: 1,
          ruling: { decision: 'reject', reason: 'not reproducible' }
        })
      ]
    )
    const header = container.querySelector('[data-testid="review-round-header"]')?.textContent
    expect(header).toContain('Round 2 of 3 · threshold HIGH')
    expect(header).toContain('Closure range aaaaaaa..bbbbbbb')
    expect(header).toContain('Dismissed findings carried: 1')
    const lensRows = container.querySelector('[data-testid="review-lens-status"]')?.textContent
    expect(lensRows).toContain('Correctness (C)')
    expect(lensRows).toContain('reported')
    expect(lensRows).toContain('relaunched 1')
    expect(container.querySelector('[data-testid="review-blocked-banner"]')).toBeNull()
    const row = container.querySelector('[data-testid="finding-row-C-1"]')?.textContent ?? ''
    expect(row).toContain('Correctness (C)')
    expect(row).toContain('HIGH →')
    expect(container.querySelector('[data-testid="finding-effective-C-1"]')?.textContent).toContain(
      'LOW'
    )
    expect(row).toContain('cosmetic only')
    expect(container.querySelector('[data-testid="finding-effective-C-2"]')).toBeNull()
    expect(container.querySelector('[data-testid="finding-veto-C-2"]')).toBeNull()
    expect(container.querySelector('[data-testid="review-fix-packets"]')?.textContent).toContain(
      'FP-1'
    )
    await act(async () => {
      fireEvent.click(container.querySelector('[data-testid="finding-veto-C-1"]')!)
    })
    expect(stageVeto).toHaveBeenCalledWith({ id: 'ws-1', findingId: 'C-1' })
    expect(container.querySelector('[data-testid="review-veto-sent"]')?.textContent).toBe(
      'Veto sent for C-1.'
    )
  })

  it('says veto is unavailable, without claiming it was sent, when the bridge method is missing', () => {
    const container = render(
      [makeRound({ lenses: { correctness: makeLensState('reported') } })],
      [makeLedgerEntry('C-1', 'HIGH', { ruling: { reason: 'real' } })]
    )
    act(() => {
      fireEvent.click(container.querySelector('[data-testid="finding-veto-C-1"]')!)
    })
    expect(container.querySelector('[data-testid="review-veto-unavailable"]')?.textContent).toBe(
      "Veto isn't available in this build."
    )
    expect(container.querySelector('[data-testid="review-veto-sent"]')).toBeNull()
  })

  it('does not report a veto as sent when the call rejects', async () => {
    stageVeto.mockRejectedValueOnce(new Error('offline'))
    Object.defineProperty(window, 'api', {
      value: { workstreams: { stageVeto } },
      configurable: true
    })
    const container = render(
      [makeRound({ lenses: { correctness: makeLensState('reported') } })],
      [makeLedgerEntry('C-1', 'HIGH', { ruling: { reason: 'real' } })]
    )
    await act(async () => {
      fireEvent.click(container.querySelector('[data-testid="finding-veto-C-1"]')!)
    })
    expect(container.querySelector('[data-testid="review-veto-failed"]')?.textContent).toBe(
      'Veto failed for C-1.'
    )
    expect(container.querySelector('[data-testid="review-veto-sent"]')).toBeNull()
  })

  it('warns when a lens is blocked', () => {
    const container = render(
      [
        makeRound({
          lenses: { correctness: makeLensState('reported'), security: makeLensState('blocked', 2) }
        })
      ],
      []
    )
    expect(container.querySelector('[data-testid="review-blocked-banner"]')?.textContent).toContain(
      'never counts as a pass'
    )
    expect(container.querySelector('[data-testid="review-lens-status"]')?.textContent).toContain(
      'blocked'
    )
  })

  it('flags the round cap while a HIGH finding is still open', () => {
    const container = render(
      [makeRound({ round: 3, lenses: { correctness: makeLensState('reported') } })],
      [makeLedgerEntry('C-1', 'HIGH', { ruling: { reason: 'real' } })]
    )
    expect(container.querySelector('[data-testid="review-cap-banner"]')?.textContent).toContain(
      'Round cap reached with 1 open findings'
    )
    expect(container.querySelector('[data-testid="review-round-header"]')?.textContent).toContain(
      'Round 3 of 3'
    )
  })

  it('counts open findings by the ledger rules: vetoed entries open, merged fixes closed, rejected and unruled ignored', () => {
    const capBanner = (ledger: LedgerEntry[], rounds: LensRoundRecord[]) =>
      render(rounds, ledger).querySelector('[data-testid="review-cap-banner"]')?.textContent ?? null
    const reported = { correctness: makeLensState('reported') }

    expect(
      capBanner(
        [
          makeLedgerEntry('C-1', 'HIGH', { ruling: { decision: 'reject', reason: 'no' } }),
          makeLedgerEntry('C-2', 'HIGH')
        ],
        [makeRound({ round: 3, lenses: reported })]
      )
    ).toBeNull()
    expect(
      capBanner(
        [
          makeLedgerEntry('C-1', 'HIGH', {
            ruling: { decision: 'reject', reason: 'no' },
            vetoedAt: '2026-12-07T10:00:00.000Z'
          })
        ],
        [makeRound({ round: 3, lenses: reported })]
      )
    ).toContain('1 open findings')
    expect(
      capBanner(
        [makeLedgerEntry('C-1', 'HIGH', { ruling: { reason: 'real' } })],
        [
          makeRound({
            round: 2,
            lenses: reported,
            fixPackets: [makeFixPacket('FP-1', ['C-1'], 'merged')]
          }),
          makeRound({ round: 3, lenses: reported })
        ]
      )
    ).toBeNull()
    expect(
      capBanner(
        [makeLedgerEntry('C-1', 'HIGH', { ruling: { reason: 'real' }, lastSeenRound: 3 })],
        [
          makeRound({
            round: 2,
            lenses: reported,
            fixPackets: [makeFixPacket('FP-1', ['C-1'], 'merged')]
          }),
          makeRound({ round: 3, lenses: reported })
        ]
      )
    ).toContain('1 open findings')
  })

  it('shows a clean summary once the stage passed', () => {
    const container = render(
      [makeRound({ lenses: { correctness: makeLensState('reported') } })],
      [],
      { status: 'passed' }
    )
    expect(container.querySelector('[data-testid="review-clean-summary"]')?.textContent).toContain(
      'Clean'
    )
    expect(container.querySelector('[data-testid="review-cap-banner"]')).toBeNull()
    expect(container.querySelector('[data-testid="review-digest"]')).toBeNull()
  })

  it('renders nothing for standard stages', () => {
    expect(render(null, []).innerHTML).toBe('')
  })
})
