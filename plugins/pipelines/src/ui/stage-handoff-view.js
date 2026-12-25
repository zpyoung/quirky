import { fillText } from './test-commands-view.js'

const HANDOFF_POLICIES = {
  continue: ['handoffContinue', 'handoffContinueHint'],
  handoff: ['handoffHandoff', 'handoffHandoffHint'],
  'evidence-only': ['handoffEvidence', 'handoffEvidenceHint'],
  clean: ['handoffClean', 'handoffCleanHint'],
  adaptive: ['handoffAdaptive', 'handoffAdaptiveHint']
}

function handoffRows(stage) {
  const { rounds } = stage
  if (!rounds) {
    return [{ side: 'stage', label: '{stage}', own: stage.handoff }]
  }
  return rounds.mode === 'single-agent'
    ? [{ side: 'agent', label: '{stage}', own: rounds.agent.handoff }]
    : [
        { side: 'check', label: 'handoffReviewer', own: rounds.check.handoff },
        { side: 'fix', label: 'handoffFixer', own: rounds.fix.handoff }
      ]
}

function handoffRow({ el, t, busy, onChange }, stage, { side, label, own }) {
  const inherited = side === 'stage' ? undefined : stage.handoff
  const policy = (own ?? inherited)?.policy ?? ''
  const select = el('select', { disabled: busy || undefined }, [
    inherited && !own ? null : el('option', { value: '', text: t.handoffNotSet }),
    ...Object.entries(HANDOFF_POLICIES).map(([value, [name]]) =>
      el('option', { value, text: t[name] })
    )
  ])
  select.value = policy
  select.addEventListener('change', () => {
    void onChange({ stageId: stage.id, side, policy: select.value || null })
  })
  return el('label', {}, [
    fillText(t[label] ?? label, { stage: stage.name }),
    select,
    el('span', {
      className: 'status-line',
      text: t[HANDOFF_POLICIES[policy]?.[1] ?? 'handoffNotSetHint']
    })
  ])
}

/** What each stage's new agent sessions inherit. Every choice saves a new revision at once. */
export function renderStageHandoffs(view, stages) {
  const { el, t } = view
  return el('section', { className: 'launch-form', 'aria-label': t.handoffTitle }, [
    el('strong', { text: t.handoffTitle }),
    el('p', { className: 'status-line', text: t.handoffExplained }),
    ...stages.flatMap((stage) => handoffRows(stage).map((row) => handoffRow(view, stage, row)))
  ])
}

const handoffWords = (code) => code.replaceAll(/[_-]/g, ' ')

const COPY_LEFT_OUT = {
  grant_withdrawn: 'copyGrantWithdrawn',
  grant_unknown: 'copyGrantUnknown',
  expired: 'copyExpired',
  deleted: 'copyDeleted',
  content_changed: 'copyContentChanged',
  content_unavailable: 'copyContentUnavailable',
  policy: 'copyPolicy'
}

function leftOutText(t, { id, reason }) {
  const place = /^resource-(\d+)$/.exec(id)
  return place
    ? fillText(t[COPY_LEFT_OUT[reason] ?? 'copyOther'], {
        number: Number(place[1]) + 1,
        reason: handoffWords(reason)
      })
    : `${id}: ${handoffWords(reason)}`
}

/** Says what one session was given in place of the session before it. */
export function renderSessionHandoff({ el, t }, handoff) {
  const name = (policy) => t[HANDOFF_POLICIES[policy]?.[0]] ?? policy
  const { requested, effective, reason } = handoff.policy
  return el('div', { className: 'run-session' }, [
    el('span', {
      text:
        requested === effective
          ? fillText(t.handoffUsed, { policy: name(effective) })
          : fillText(t.handoffUsedInstead, {
              policy: name(effective),
              requested: name(requested),
              reason: handoffWords(reason)
            })
    }),
    el('span', {
      text: fillText(t.handoffCounts, {
        passed: handoff.passed,
        withheld: handoff.withheld.length
      })
    }),
    ...handoff.withheld.map((item) => el('span', { text: leftOutText(t, item) })),
    handoff.gaps.length > 0 ? el('span', { text: t.handoffShared }) : null
  ])
}
