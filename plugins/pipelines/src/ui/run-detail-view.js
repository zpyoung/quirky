import { pickRunDetailLocale } from './run-detail-locales.js'
import { handoffPolicyName, renderSessionHandoff } from './stage-handoff-view.js'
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

function sessionRow(view, session) {
  const { el, t, handoffs, openSession } = view
  const rt = pickRunDetailLocale(typeof navigator !== 'undefined' ? navigator.language : 'en')
  const handoff = handoffs?.find(({ sessionId }) => sessionId === session.sessionId)
  const status = el('span', { className: 'run-session-status', role: 'status' })
  const openButton =
    openSession && session.sessionId && session.endedAt === null
      ? el('button', {
          type: 'button',
          text: rt.openSession,
          onClick: async (event) => {
            const button = event.currentTarget
            button.disabled = true
            let opened = false
            try {
              opened = await openSession(session.sessionId)
            } catch {
              opened = false
            }
            if (opened) {
              status.textContent = ''
              button.remove()
            } else {
              status.textContent = fillText(rt.sessionOpenFailed, { id: session.sessionId })
              button.remove()
            }
          }
        })
      : null
  const row = el('div', { className: 'run-session' }, [
    el('span', {
      text: joined([
        session.role ? fillText(rt.sessionRole, { role: session.role }) : '',
        attemptText(t, session.attempt),
        [session.agent, session.model].filter(Boolean).join(' / '),
        session.memberKey,
        session.surface || '',
        session.endedAt === null ? rt.sessionStillOpen : '',
        formatCost(t, session.cost)
      ])
    }),
    session.castReason
      ? el('span', { className: 'run-cast-reason', text: session.castReason })
      : null,
    session.taintedAsAuthor ? el('span', { className: 'run-tainted', text: rt.castTainted }) : null,
    el('span', {
      className: 'run-session-id',
      text: fillText(t.sessionId, { id: session.sessionId })
    }),
    openButton,
    status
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
      ? el('div', {}, [
          el('code', { className: 'run-check-command', text: check.command }),
          ` ${commandPlace(t, check.cwd)}`
        ])
      : null
  ])
}

function verdictRow(view, verdict) {
  const { el } = view
  const rt = pickRunDetailLocale(typeof navigator !== 'undefined' ? navigator.language : 'en')
  const label = verdict.status === 'pass' ? rt.verdictPass : rt.verdictFail
  return el('div', {
    text: joined([
      `${label} ${verdict.memberKey}`,
      verdict.round === null || verdict.round === undefined
        ? ''
        : fillText(rt.round, { number: verdict.round }),
      verdict.relayed ? rt.verdictRelayed.trim() : '',
      verdict.findingCount ? fillText(rt.findings, { count: verdict.findingCount }) : '',
      verdict.summary || ''
    ])
  })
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

const RECHECK = {
  running: 'recheckRunning',
  passed: 'recheckPassed',
  failed: 'recheckFailed',
  unavailable: 'recheckUnavailable',
  discarded: 'recheckDiscarded',
  interrupted: 'recheckInterrupted',
  reused: 'recheckReused'
}

function recheckRow({ el, t }, stages, recheck) {
  const neededBy = stages.find(({ stageId }) => stageId === recheck.neededBy.stageId)
  const short = (commit) => (commit || '…').slice(0, 8)
  const policy = handoffPolicyName(t, recheck.strategy)
  return el('div', {
    text: joined([
      fillText(t.recheckFor, { stage: neededBy?.name ?? recheck.neededBy.stageId }),
      recheck.member.key,
      `${short(recheck.from)} → ${short(recheck.to)}`,
      t[RECHECK[recheck.outcome]],
      recheck.outcome === 'reused'
        ? ''
        : fillText(t.recheckBecause, {
            reason: recheck.reasons.map((code) => code.replaceAll('_', ' ')).join(', ')
          }),
      recheck.outcome === 'reused' || recheck.elapsedMs === null
        ? ''
        : fillText(t.recheckTook, { seconds: (recheck.elapsedMs / 1000).toFixed(1) }),
      recheck.strategy === 'untracked' ? '' : fillText(t.recheckAfter, { policy })
    ])
  })
}

const REQUIREMENT = {
  met: 'requirementMet',
  partial: 'requirementPartial',
  missing: 'requirementMissing',
  unverified: 'requirementUnverified'
}

/** What the run's checks say about each requirement it was started with. */
export function renderRequirements({ el, t }, requirements) {
  return requirements.length === 0
    ? null
    : el('section', { className: 'stage-pill run-stage', 'aria-label': t.requirementsTitle }, [
        el('div', { text: t.requirementsTitle }),
        ...requirements.map(({ id, state }) =>
          el('div', { text: `${id} · ${t[REQUIREMENT[state]]}` })
        )
      ])
}

function decisionRow({ el }, decision) {
  const words = (code) => (code || '').replaceAll(/[_-]/g, ' ')
  return el('div', {
    text: joined([
      words(decision.kind),
      decision.question || '',
      words(decision.optionId) || words(decision.state),
      decision.by,
      decision.reply || ''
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
    'inputs-unknown': t.stagePassedInputsUnknown,
    'fails-now': t.stagePassedNowFails
  }[completion.kind]
}

/** Sessions, checks and verdicts grouped by the round they belong to, oldest round first. */
export function groupStageRounds(stage) {
  const byRound = new Map()
  const at = (round) => {
    const key = round === null || round === undefined ? -1 : round
    if (!byRound.has(key)) {
      byRound.set(key, { round: key, sessions: [], checks: [], verdicts: [] })
    }
    return byRound.get(key)
  }
  for (const session of stage.sessions || []) {
    at(session.round).sessions.push(session)
  }
  for (const check of stage.checks || []) {
    at(check.round).checks.push(check)
  }
  for (const verdict of stage.verdicts || []) {
    at(verdict.round).verdicts.push(verdict)
  }
  return [...byRound.values()]
    .filter((group) => group.sessions.length + group.checks.length + group.verdicts.length > 0)
    .sort((a, b) => a.round - b.round)
}

function stageMeta(view, stage, rt) {
  const { t } = view
  return joined([
    stageStatusText(t, stage),
    stage.gateLabel ? fillText(rt.gate, { gate: stage.gateLabel }) : '',
    stage.required ? rt.required : '',
    stage.interactive ? rt.interactive : '',
    stage.skill ? fillText(rt.skill, { skill: stage.skill }) : '',
    stage.roundsMax ? fillText(rt.roundsUpTo, { count: stage.roundsMax }) : '',
    stage.roundsMode === 'check-then-fix'
      ? rt.roundsCheckFix
      : stage.roundsMode === 'single-agent'
        ? rt.roundsSingleAgent
        : '',
    `attempts: ${stage.attempts}`,
    stage.relaunches ? fillText(rt.relaunches, { count: stage.relaunches }) : '',
    formatCost(t, stage.cost)
  ])
}

function handoffSection(view, stage, rt) {
  const { el } = view
  const sections = []
  if (stage.previousHandoff?.note) {
    sections.push(
      el('div', { className: 'run-stage-section' }, [
        el('div', {
          className: 'run-section-title',
          text: `${rt.handoffFromPrevious} (${stage.previousHandoff.stageName ?? ''})`
        }),
        el('p', { className: 'run-handoff-note', text: stage.previousHandoff.note })
      ])
    )
  }
  if (stage.handoffNote) {
    sections.push(
      el('div', { className: 'run-stage-section' }, [
        el('div', { className: 'run-section-title', text: rt.handoffNote }),
        el('p', { className: 'run-handoff-note', text: stage.handoffNote })
      ])
    )
  } else if (stage.status && stage.status !== 'waiting') {
    sections.push(
      el('div', { className: 'run-stage-section' }, [
        el('div', { className: 'run-section-title', text: rt.handoffNote }),
        el('p', { className: 'run-handoff-note', text: rt.handoffNone })
      ])
    )
  }
  if ((stage.declaredOutputs || []).length > 0) {
    sections.push(
      el('div', { className: 'run-stage-section' }, [
        el('div', { className: 'run-section-title', text: rt.declaredOutputs }),
        ...stage.declaredOutputs.map(({ key, path }) =>
          el('div', {}, [el('code', { text: `${key}: ${path}` })])
        )
      ])
    )
  }
  return sections
}

function advanceSection(view, stage, rt) {
  const { el, advance, onAdvance, busy } = view
  if (!advance || advance.stageId !== stage.stageId || !onAdvance) {
    return null
  }
  const note = el('textarea', {
    rows: 3,
    maxlength: 2000,
    placeholder: rt.handoffNotePlaceholder,
    'aria-label': rt.handoffNoteLabel
  })
  const button = el('button', {
    type: 'button',
    text: rt.advanceStage,
    disabled: busy || undefined
  })
  button.addEventListener('click', async () => {
    button.disabled = true
    try {
      await onAdvance(stage.stageId, note.value.trim() || undefined)
    } finally {
      button.disabled = Boolean(busy)
    }
  })
  return el('div', { className: 'run-advance' }, [
    el('p', { className: 'run-export-note', text: rt.advanceHint }),
    el('label', {}, [rt.handoffNoteLabel, note]),
    button
  ])
}

/** One stage of a run: when it ran, who worked on it, its rounds, gate, handoff and what it cost. */
export function renderRunStage(view, stage) {
  const { el, stages = [], rechecks = [], wait, outputs = [], saveButton } = view
  const rt = pickRunDetailLocale(typeof navigator !== 'undefined' ? navigator.language : 'en')
  const span = timeSpan(stage.openedAt, stage.finishedAt)

  const body = []
  if (stage.roundsMode) {
    for (const group of groupStageRounds(stage)) {
      const inProgress =
        group.round === stage.round &&
        (stage.status === 'in-round' || stage.status === 'open' || stage.status === 'checking-gate')
      body.push(
        el('div', { className: 'run-round' }, [
          el('div', {
            className: 'run-round-title',
            text: joined([
              group.round >= 0 ? fillText(rt.round, { number: group.round }) : '',
              inProgress ? rt.roundInProgress : ''
            ])
          }),
          ...group.sessions.map((session) => sessionRow(view, session)),
          ...group.verdicts.map((verdict) => verdictRow(view, verdict)),
          ...group.checks.map((check) => checkRow(view, check))
        ])
      )
    }
  } else {
    body.push(
      ...(stage.sessions || []).map((session) => sessionRow(view, session)),
      ...(stage.verdicts || []).map((verdict) => verdictRow(view, verdict)),
      ...stage.checks.map((check) => checkRow(view, check))
    )
  }

  return el('div', { className: 'stage-pill run-stage' }, [
    el('div', {
      className: 'run-stage-head',
      text: `${stage.name} · ${stageMeta(view, stage, rt)}`
    }),
    renderStageWait(el, navigator.language, wait, stage.stageId),
    span ? el('div', { text: span }) : null,
    ...body,
    ...rechecks
      .filter(({ stageId }) => stageId === stage.stageId)
      .map((recheck) => recheckRow(view, stages, recheck)),
    ...(stage.advice || []).map((advice) => adviceRow(view, advice)),
    ...(stage.decisions || []).map((decision) => decisionRow(view, decision)),
    ...handoffSection(view, stage, rt),
    ...outputs
      .filter(({ stageId }) => stageId === stage.stageId)
      .map(({ id, path }) =>
        el('div', { className: 'row-actions' }, [
          el('code', { text: path }),
          saveButton ? saveButton({ type: 'output', id, title: path }) : null
        ])
      ),
    advanceSection(view, stage, rt)
  ])
}
