import { renderSessionHandoff } from './stage-handoff-view.js'
import { commandPlace, fillText } from './test-commands-view.js'
import { renderStageWait } from './stage-wait-view.js'

const COST_QUALITY = {
  reported: 'costReported',
  estimated: 'costEstimated',
  partial: 'costPartial'
}

export function formatCost(t, cost) {
  if (!cost || cost.quality === 'unavailable') {
    return t.costUnavailable
  }
  if (cost.micros === null) {
    return t.costMixed
  }
  const amount = (Number(cost.micros) / 1_000_000).toFixed(4)
  return `${cost.currency || 'USD'} ${amount} (${t[COST_QUALITY[cost.quality]] || cost.quality})`
}

function timeSpan(from, to) {
  const time = (value) => new Date(value).toLocaleString()
  return from ? `${time(from)} – ${to ? time(to) : '…'}` : ''
}

function joined(parts) {
  return parts.filter(Boolean).join(' · ')
}

function attemptText(t, attempt) {
  return attempt === null || attempt === undefined ? '' : fillText(t.attempt, { number: attempt })
}

function sessionRow({ el, t, handoffs }, session) {
  const handoff = handoffs?.find(({ sessionId }) => sessionId === session.sessionId)
  const row = el('div', { className: 'run-session' }, [
    el('span', {
      text: joined([
        attemptText(t, session.attempt),
        [session.agent, session.model].filter(Boolean).join(' / '),
        session.memberKey,
        formatCost(t, session.cost)
      ])
    }),
    el('span', { text: fillText(t.sessionId, { id: session.sessionId }) })
  ])
  return handoff ? el('div', {}, [row, renderSessionHandoff({ el, t }, handoff)]) : row
}

function checkRow({ el, t }, check) {
  return el('div', {}, [
    joined([
      attemptText(t, check.attempt),
      `[${check.outcome}] ${check.memberKey}: ${check.diagnostic}`
    ]),
    check.command
      ? el('div', {}, [el('code', { text: check.command }), ` ${commandPlace(t, check.cwd)}`])
      : null
  ])
}

const ADVICE = {
  continue: 'adviceContinue',
  reset: 'adviceReset',
  pivot: 'advicePivot',
  rotate: 'adviceRotate',
  backtrack: 'adviceBacktrack',
  explore: 'adviceExplore',
  wait: 'adviceWait',
  escalate: 'adviceEscalate',
  terminate: 'adviceTerminate'
}

function adviceRow({ el, t }, advice) {
  const words = (code) => (code || '').replaceAll(/[_-]/g, ' ')
  return el('div', {
    text: joined([
      attemptText(t, advice.attempt),
      advice.action
        ? fillText(t.adviceGiven, {
            action: t[ADVICE[advice.action]],
            reason: words(advice.reason)
          })
        : '',
      advice.veto ? fillText(t.adviceVetoed, { reason: words(advice.veto) }) : t.adviceFollowed,
      advice.outcome ? fillText(t.adviceOutcome, { progress: words(advice.outcome) }) : '',
      advice.source === 'provider'
        ? fillText(t.adviceCost, {
            cost: advice.costUsd === null ? t.costUnavailable : `USD ${advice.costUsd.toFixed(4)}`
          })
        : ''
    ])
  })
}

function decisionRow({ el }, decision) {
  const words = (code) => (code || '').replaceAll('-', ' ')
  return el('div', {
    text: joined([
      words(decision.kind),
      words(decision.optionId) || words(decision.state),
      decision.by
    ])
  })
}

function stageStatusText(t, stage) {
  const completion = stage.completion
  if (!completion) {
    return stage.status
  }
  if (completion.kind === 'skipped') {
    return completion.reason ? `${t.stageSkipped} · ${completion.reason}` : t.stageSkipped
  }
  return {
    verified: t.stagePassedVerified,
    'review-unchecked': t.stagePassedReviewUnchecked,
    approved: t.stagePassedApproved,
    'liaison-approved': t.stagePassedLiaisonApproved,
    accepted: t.stagePassedAccepted,
    'input-changed': t.stagePassedInputChanged,
    'inputs-unknown': t.stagePassedInputsUnknown
  }[completion.kind]
}

/** One stage of a run: when it ran, who worked on it, what its checks found and what it cost. */
export function renderRunStage(view, stage, wait) {
  const { el, t, outputs, saveButton } = view
  const span = timeSpan(stage.openedAt, stage.finishedAt)
  return el('div', { className: 'stage-pill run-stage' }, [
    el('div', {
      text: `${stage.name} · ${stageStatusText(t, stage)} · attempts: ${stage.attempts} · ${formatCost(t, stage.cost)}`
    }),
    renderStageWait(el, navigator.language, wait, stage.stageId),
    span ? el('div', { text: span }) : null,
    ...(stage.sessions || []).map((session) => sessionRow(view, session)),
    ...stage.checks.map((check) => checkRow(view, check)),
    ...(stage.advice || []).map((advice) => adviceRow(view, advice)),
    ...(stage.decisions || []).map((decision) => decisionRow(view, decision)),
    ...outputs
      .filter(({ stageId }) => stageId === stage.stageId)
      .map(({ id, path }) =>
        el('div', { className: 'row-actions' }, [
          el('code', { text: path }),
          saveButton({ type: 'output', id, title: path })
        ])
      )
  ])
}
