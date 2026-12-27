import { button } from './datasets-view.js'
import { el, facts, table } from './element.js'
import { amountText, prose } from './experiment-view.js'
import { areValid, field, textOf } from './outcome-fields.js'
import { outcomeValues } from './outcome-report-view.js'
import { pageButtons } from './reviewer-results-view.js'

const STATES = ['confirmed', 'failed', 'pending', 'unknown']
const named = ({ t, has }, key, fallback) => (has(key) ? t(key) : fallback)
const heading = (text) => el('h1', { tabindex: -1, 'data-focus': 'heading' }, text)

function outcomeText(context, { state, from, reason }) {
  if (from === 'issue') {
    return outcomeValues(context).outcome({ state, reason })
  }
  const why = context.reasonText({ code: reason })
  return state === 'unknown'
    ? context.t('loops.outcomeUnknown', { reason: why })
    : `${context.t(`outcomes.state.${state}`)}: ${why}`
}

/** What the loop says about itself. It never counts as the outcome. */
const endText = (context, state, ended) =>
  state === null
    ? context.t('unknown')
    : named(context, `loops.end.${state === 'open' ? 'open' : ended}`, context.t('unknown'))

const costText = ({ t, values }, cost) =>
  cost ? values.cost({ currency: 'USD', ...cost }) : t('unknown')

function policyText(context, policy) {
  const { t } = context
  const say = (kind, value) => named(context, `loops.${kind}.${value}`, value)
  return [
    say('preset', policy.preset),
    say('pacing', policy.pacing),
    policy.handoff === null
      ? say('session', policy.sessionPolicy)
      : t('loops.inherits', { what: say('handoff', policy.handoff) }),
    policy.advice && say('advice', policy.advice),
    policy.asksBeforeNext && t('loops.asksFirst'),
    policy.checkpointRecovery && say('recovery', policy.checkpointRecovery),
    policy.limits.length > 0 &&
      t('loops.limits', { limits: policy.limits.map((limit) => say('limit', limit)).join(', ') })
  ]
    .filter(Boolean)
    .join(' · ')
}

function gapLine({ problem, completeAt, isPartial, unreadable, waiting }, { t, reasonText }) {
  const gaps = [
    problem && reasonText({ code: problem }),
    completeAt === null
      ? t('loops.gap.neverComplete')
      : isPartial && !problem && t('loops.gap.partial'),
    unreadable > 0 && t('loops.gap.unreadable', { count: unreadable }),
    waiting > 0 && t('loops.gap.waiting', { count: waiting })
  ].filter(Boolean)
  return gaps.length > 0 ? el('p', {}, t('loops.missing', { gaps: gaps.join(', ') })) : null
}

const countFacts = ({ loops, outcomes }, { t }) =>
  facts([
    [t('loops'), String(loops)],
    ...STATES.map((state) => [t(`outcomes.state.${state}`), String(outcomes[state])])
  ])

/** The range takes every unknown outcome both ways. Too little evidence gets no range at all. */
function rangeText(context, { loops }, policy) {
  const { t } = context
  if (policy.isEnough) {
    const { low, high } = policy.share
    return `${amountText(context, 'share', low)}–${amountText(context, 'share', high)}`
  }
  return policy.loops < loops
    ? t('loops.tooFew', { count: policy.loops, needed: loops })
    : t('loops.tooUnknown', {
        count: policy.confirmed + policy.failed,
        total: policy.loops + policy.uncounted
      })
}

function conditionsName(conditions, context) {
  const { t } = context
  return [
    named(context, `loops.goal.${conditions.objective}`, conditions.objective),
    conditions.agent,
    conditions.model,
    conditions.judge && `${t('loops.judge')}: ${conditions.judge}`,
    named(context, `task.${conditions.taskClass}`, conditions.taskClass),
    `${t('risk')}: ${named(context, `level.${conditions.risk}`, conditions.risk)}`
  ]
    .filter(Boolean)
    .join(' · ')
}

function comparedGroup(group, minimum, context) {
  const { t, values } = context
  const { conditions, policies, policyCount, state, ahead } = group
  const name = conditionsName(conditions, context)
  const typical = (text, { missing }) =>
    missing > 0 ? t('loops.withUnknown', { value: text, count: missing }) : text
  const verdict = {
    ahead: () => t('loops.ahead', { policy: policyText(context, ahead) }),
    'no-clear-difference': () => t('loops.noDifference'),
    'too-few': () => (policyCount === 1 ? t('loops.oneWay') : null)
  }[state]()
  const actions = [
    state === 'ahead' && context.recommend
      ? button(`recommend:${group.scopeDigest ?? name}`, t('loops.recommend'), () =>
          context.recommend(conditions)
        )
      : null,
    group.choiceDigest && context.clearPolicy
      ? button(`clear-choice:${group.scopeDigest ?? name}`, t('loops.recClearChoice'), () =>
          context.clearPolicy(conditions)
        )
      : null
  ].filter(Boolean)
  return el(
    'section',
    { 'aria-label': name },
    el('h3', {}, name),
    verdict ? el('p', {}, verdict) : null,
    group.choiceDigest ? el('p', { class: 'muted' }, t('loops.choiceKept')) : null,
    actions.length > 0 ? el('div', { class: 'actions' }, actions) : null,
    table(
      name,
      [
        t('loops.policy'),
        t('loops'),
        t('outcomes.state.confirmed'),
        t('outcomes.state.failed'),
        t('outcomes.state.unknown'),
        t('loops.range'),
        t('loops.typicalCost'),
        t('loops.typicalTime')
      ],
      policies.map((policy) => [
        prose(policyText(context, policy.policy)),
        String(policy.loops),
        String(policy.confirmed),
        String(policy.failed),
        String(policy.unknown),
        rangeText(context, minimum, policy),
        typical(
          policy.cost.median === null
            ? t('unknown')
            : amountText(context, 'usd-micros', policy.cost.median),
          policy.cost
        ),
        typical(values.duration(policy.activeMs.median), policy.activeMs)
      ])
    ),
    moreLine(policyCount - policies.length, context)
  )
}

const moreLine = (count, { t }) =>
  count > 0 ? el('p', { class: 'muted' }, t('loops.more', { count })) : null

function comparison({ groups, groupCount, minimum, leftOut }, context) {
  const { t, reasonText } = context
  return el(
    'section',
    { 'aria-label': t('loops.compare') },
    el('h2', {}, t('loops.compare')),
    el('p', { class: 'muted' }, t('loops.compareNote')),
    groups.length === 0
      ? el('p', {}, t('loops.tooFew', { count: 0, needed: minimum.loops }))
      : groups.map((group) => comparedGroup(group, minimum, context)),
    moreLine(groupCount - groups.length, context),
    leftOut.length > 0
      ? el(
          'p',
          { class: 'muted' },
          t('loops.leftOut', {
            reasons: leftOut
              .map(({ code, count }) => `${reasonText({ code })} (${count})`)
              .join(', ')
          })
        )
      : null
  )
}

/** All that a paired device sees. */
export function loopCounts({ counts, history }, context) {
  const { t, back } = context
  return [
    el('div', { class: 'actions' }, button('back', t('outcomes.back'), back)),
    heading(t('loops')),
    gapLine(history, context),
    countFacts(counts, context),
    el('p', { class: 'muted' }, t('loops.onDesktop'))
  ]
}

/**
 * The owner's reviewed scope for pinning: every value is typed on the card, and
 * nothing is prefilled, assumed or invented here. An incomplete form refuses.
 */
function prepForm(rec, scopeId, context) {
  const { t } = context
  const field = (suffix, labelKey) =>
    el(
      'div',
      {},
      el('label', { for: `prep-${suffix}-${scopeId}` }, t(labelKey)),
      el('input', { id: `prep-${suffix}-${scopeId}`, type: 'text', inputmode: 'decimal' })
    )
  const read = (suffix) => document.getElementById(`prep-${suffix}-${scopeId}`)?.value?.trim() ?? ''
  return el(
    'div',
    {},
    field('cost', 'loops.prepCost'),
    field('minutes', 'loops.prepMinutes'),
    field('repairs', 'loops.prepRepairs'),
    field('minimum', 'loops.prepMinimum'),
    field('decision', 'loops.prepDecision'),
    field('days', 'loops.prepDays'),
    button(`prepare-candidate:${scopeId}`, t('loops.candPrepare'), () => {
      const costUsd = Number(read('cost'))
      const minutes = Number(read('minutes'))
      const maximumRepairs = Number(read('repairs'))
      const minimumUnits = Number(read('minimum'))
      const days = Number(read('days'))
      const reviewerDecisionId = read('decision')
      const valid =
        costUsd > 0 &&
        minutes > 0 &&
        Number.isInteger(maximumRepairs) &&
        maximumRepairs >= 0 &&
        Number.isInteger(minimumUnits) &&
        minimumUnits >= 1 &&
        Number.isInteger(days) &&
        days >= 1 &&
        reviewerDecisionId.length > 0
      if (!valid) {
        context.invalidInput?.()
        return
      }
      context.prepareCandidate({
        policyDigest: rec.policyDigest,
        baselinePolicyDigest:
          rec.choiceDigest && rec.choiceDigest !== rec.policyDigest
            ? rec.choiceDigest
            : rec.alternatives[0].policyDigest,
        conditions: rec.conditions,
        limits: {
          currency: 'USD',
          costMicros: Math.round(costUsd * 1_000_000),
          activeMs: Math.round(minutes * 60_000),
          trialTimeoutMs: Math.round(minutes * 60_000),
          maximumRepairs
        },
        minimumUnits,
        reviewerDecisionId,
        approvalExpiresAt: Date.now() + days * 86_400_000
      })
    })
  )
}

function recommendationsSection(recommendations, context) {
  const { t, reasonText } = context
  if (!recommendations || recommendations.length === 0) {
    return null
  }
  return el(
    'section',
    { 'aria-label': t('loops.recommendations') },
    el('h2', {}, t('loops.recommendations')),
    recommendations.map((rec) => {
      const { evidence } = rec
      const scopeId = rec.scopeDigest ?? rec.policyDigest
      const clearChoice =
        rec.choiceDigest && context.clearPolicy
          ? button(`clear-choice:${scopeId}`, t('loops.recClearChoice'), () =>
              context.clearPolicy(rec.conditions)
            )
          : null
      const choiceLine = rec.choiceDigest
        ? el(
            'p',
            { class: 'muted' },
            rec.choiceDigest === rec.policyDigest ? t('loops.recKept') : t('loops.choiceKept')
          )
        : null
      return el(
        'section',
        {
          'aria-label': `${conditionsName(rec.conditions, context)} · ${policyText(context, rec.policy)}`
        },
        el('h3', {}, policyText(context, rec.policy)),
        el('p', { class: 'muted' }, conditionsName(rec.conditions, context)),
        el('p', {}, t('loops.recInactive')),
        el(
          'p',
          { class: 'muted' },
          t('loops.recEvidence', {
            confirmed: evidence.confirmed,
            failed: evidence.failed,
            unknown: evidence.unknown,
            uncounted: evidence.uncounted,
            loops: evidence.loops
          })
        ),
        el('p', { class: 'muted' }, t('loops.recBinding')),
        choiceLine,
        rec.isIntact
          ? el(
              'div',
              { class: 'actions' },
              context.keepPolicy
                ? button(`keep:${scopeId}`, t('loops.recKeep'), () =>
                    context.keepPolicy(rec.policyDigest, rec.conditions)
                  )
                : null,
              context.prepareCandidate &&
                (rec.choiceDigest && rec.choiceDigest !== rec.policyDigest
                  ? rec.choiceDigest
                  : rec.alternatives?.[0]?.policyDigest)
                ? prepForm(rec, scopeId, context)
                : null,
              context.withdrawPolicy
                ? button(`withdraw:${scopeId}`, t('loops.recWithdraw'), () =>
                    context.withdrawPolicy(rec.policyDigest, rec.conditions)
                  )
                : null,
              clearChoice
            )
          : el(
              'div',
              {},
              el(
                'p',
                {},
                t('loops.recInvalid', {
                  reasons: (rec.invalidReasons ?? [])
                    .map(({ code }) => reasonText({ code }))
                    .join(', ')
                })
              ),
              clearChoice ? el('div', { class: 'actions' }, clearChoice) : null
            )
      )
    })
  )
}

function candidatesSection(candidates, context, openCandidateDigests = new Set()) {
  const { t, reasonText, values } = context
  if (!candidates || candidates.length === 0) {
    return null
  }
  return el(
    'section',
    { 'aria-label': t('loops.candHeading') },
    el('h2', {}, t('loops.candHeading')),
    candidates.map((candidate) => {
      const scopeId = candidate.candidateDigest ?? candidate.policyDigest
      return el(
        'section',
        {
          'aria-label': `${conditionsName(candidate.conditions, context)} · ${policyText(context, candidate.policy)}`
        },
        el('h3', {}, policyText(context, candidate.policy)),
        el('p', { class: 'muted' }, conditionsName(candidate.conditions, context)),
        el('p', {}, t('loops.candInactive')),
        el(
          'p',
          { class: 'muted' },
          t('loops.candBinding', {
            partition: candidate.dataset.partition,
            cases: candidate.cases.length,
            revision: candidate.dataset.revision
          })
        ),
        el(
          'p',
          { class: 'muted' },
          t('loops.candLimits', {
            cost: amountText(context, 'usd-micros', candidate.limits.costMicros),
            time: values.duration(candidate.limits.activeMs),
            minimum: candidate.minimumUnits
          })
        ),
        candidate.isIntact &&
          context.startPairedRun &&
          !openCandidateDigests.has(candidate.candidateDigest)
          ? el(
              'div',
              { class: 'actions' },
              button(`start-pair:${scopeId}`, t('loops.pairedStart'), () =>
                context.startPairedRun(candidate.candidateDigest)
              )
            )
          : null,
        candidate.isIntact
          ? el('p', { class: 'muted' }, t('loops.candReady'))
          : el(
              'p',
              {},
              t('loops.recInvalid', {
                reasons: (candidate.invalidReasons ?? [])
                  .map(({ code }) => reasonText({ code }))
                  .join(', ')
              })
            ),
        context.withdrawPolicy && candidate.isIntact
          ? el(
              'div',
              { class: 'actions' },
              button(`withdraw:${scopeId}`, t('loops.recWithdraw'), () =>
                context.withdrawPolicy(candidate.policyDigest, candidate.conditions)
              )
            )
          : null
      )
    })
  )
}

/**
 * One open attempt folder with its exact identity: the arm, case and path it was
 * opened for, plus the owner's own statement fields for taking it. Empty time or
 * spend stays unknown; nothing is marked answered or new-session for them.
 */
function folderRow(run, folder, context) {
  const { t } = context
  const read = (suffix) =>
    document.getElementById(`${suffix}-${folder.workspaceId}`)?.value?.trim() ?? ''
  const field = (suffix, labelKey, placeholderKey) =>
    el(
      'div',
      {},
      el('label', { for: `${suffix}-${folder.workspaceId}` }, t(labelKey)),
      el('input', {
        id: `${suffix}-${folder.workspaceId}`,
        type: 'text',
        inputmode: 'decimal',
        placeholder: placeholderKey ? t(placeholderKey) : ''
      })
    )
  return el(
    'section',
    { 'aria-label': `${folder.arm} ${folder.caseKey ?? ''}` },
    el('p', { class: 'muted' }, `${folder.arm} · ${folder.caseKey ?? t('unknown')}`),
    el(
      'p',
      { class: 'muted', 'data-folder-path': folder.workspaceId },
      folder.path ?? folder.workspaceId
    ),
    el(
      'div',
      {},
      el('label', { for: `take-ended-${folder.workspaceId}` }, t('loops.pairedEnded')),
      el(
        'select',
        { id: `take-ended-${folder.workspaceId}` },
        el('option', { value: '' }, t('loops.pairedEnded')),
        el('option', { value: 'answered' }, t('loops.pairedEndedAnswered')),
        el('option', { value: 'timed-out' }, t('loops.pairedEndedTimeout'))
      ),
      field('take-duration', 'loops.pairedDuration', 'loops.pairedDurationUnknown'),
      field('take-spend', 'loops.pairedSpend', 'loops.pairedSpendUnknown'),
      el(
        'label',
        {},
        el('input', { id: `take-session-${folder.workspaceId}`, type: 'checkbox' }),
        t('loops.pairedNewSession')
      )
    ),
    el(
      'div',
      { class: 'actions' },
      button(`take:${folder.workspaceId}`, t('loops.pairedTake'), () => {
        const ended = read('take-ended')
        if (ended !== 'answered' && ended !== 'timed-out') {
          context.invalidInput?.()
          return
        }
        const minutes = read('take-duration')
        const spendUsd = read('take-spend')
        context.takePairedAttempt(run.runId, folder.workspaceId, {
          ended,
          durationMs: minutes === '' ? null : Math.round(Number(minutes) * 60_000),
          spendMicros: spendUsd === '' ? null : Math.round(Number(spendUsd) * 1_000_000),
          isNewSession:
            document.getElementById(`take-session-${folder.workspaceId}`)?.checked ?? false
        })
      }),
      context.abandonPairedAttempt
        ? button(`abandon:${folder.workspaceId}`, t('loops.pairedAbandon'), () =>
            context.abandonPairedAttempt(run.runId, folder.workspaceId)
          )
        : null
    )
  )
}

function pairedSection(runs, comparisons, context) {
  const { t, reasonText } = context
  const completedRunIds = new Set((comparisons ?? []).map((comparison) => comparison.runId))
  if ((!runs || runs.length === 0) && (!comparisons || comparisons.length === 0)) {
    return null
  }
  const invalidLine = (item) =>
    item.isIntact
      ? null
      : el(
          'p',
          {},
          t('loops.recInvalid', {
            reasons: (item.invalidReasons ?? []).map(({ code }) => reasonText({ code })).join(', ')
          })
        )
  return el(
    'section',
    { 'aria-label': t('loops.pairedHeading') },
    el('h2', {}, t('loops.pairedHeading')),
    (runs ?? []).map((run) =>
      el(
        'section',
        { 'aria-label': `${t('loops.pairedRun')} ${run.runId}` },
        el('h3', {}, t('loops.pairedRun')),
        el(
          'p',
          { class: 'muted' },
          t('loops.pairedMeta', { cases: run.cases.length, freeze: run.freezeId })
        ),
        el(
          'p',
          { class: 'muted' },
          `${t('loops.pairedBaselineSetup')}: ${policyText(context, run.arms.baseline.policy)}`
        ),
        el(
          'p',
          { class: 'muted' },
          `${t('loops.pairedCandidateSetup')}: ${policyText(context, run.arms.candidate.policy)}`
        ),
        el('p', { class: 'muted' }, run.arms.baseline.steps.join(' · ')),
        el('p', { class: 'muted' }, run.arms.candidate.steps.join(' · ')),
        (run.openFolders ?? []).map((folder) => folderRow(run, folder, context)),
        invalidLine(run),
        run.isIntact && !completedRunIds.has(run.runId)
          ? el(
              'div',
              { class: 'actions' },
              context.openPairedAttempt
                ? button(`open-pair:${run.runId}`, t('loops.pairedOpen'), () =>
                    context.openPairedAttempt(run.runId)
                  )
                : null,
              context.scorePairedRun
                ? button(`score-pair:${run.runId}`, t('loops.pairedScore'), () =>
                    context.scorePairedRun(run.runId)
                  )
                : null,
              context.derivePairedRun
                ? button(`derive-pair:${run.runId}`, t('loops.pairedDerive'), () =>
                    context.derivePairedRun(run.runId)
                  )
                : null
            )
          : !run.isIntact && context.abandonPairedRun
            ? el(
                'div',
                { class: 'actions' },
                button(`abandon-run:${run.runId}`, t('loops.pairedAbandonRun'), () =>
                  context.abandonPairedRun(run.runId)
                )
              )
            : null
      )
    ),
    (comparisons ?? []).map((comparison) =>
      el(
        'section',
        { 'aria-label': `${t('loops.pairedComparison')} ${comparison.runId}` },
        el('h3', {}, t('loops.pairedComparison')),
        el(
          'p',
          { class: 'muted' },
          t('loops.pairedResult', {
            complete: comparison.summary.completePairs,
            planned: comparison.summary.plannedPairs,
            candidatePassed: comparison.summary.candidatePassed,
            baselinePassed: comparison.summary.baselinePassed,
            omitted: comparison.summary.omittedPairs
          })
        ),
        invalidLine(comparison)
      )
    )
  )
}

export function loopList(data, context) {
  const { t, values, back, open, turnPage, readNow } = context
  const { history, loops, counts, offset, pageSize } = data
  return [
    el(
      'div',
      { class: 'actions' },
      button('back', t('outcomes.back'), back),
      data.isObserving ? button('read-now', t('loops.readNow'), readNow) : null
    ),
    el(
      'section',
      { 'aria-label': t('loops') },
      heading(t('loops')),
      el('p', {}, t('loops.intro')),
      data.isObserving ? null : el('p', {}, t('loops.paused')),
      data.hasRule ? null : el('p', {}, t('loops.noRule')),
      gapLine(history, context),
      history.completeAt === null
        ? null
        : el(
            'p',
            { class: 'muted' },
            t('loops.lastList', { time: values.time(history.completeAt) })
          ),
      history.gaps.length > 0
        ? el(
            'p',
            { class: 'muted' },
            t('loops.pastGaps', {
              times: history.gaps
                .map(({ from, to }) => `${values.time(from)} – ${values.time(to)}`)
                .join(', ')
            })
          )
        : null,
      el('p', { class: 'muted' }, t('loops.notListed')),
      el('p', { class: 'muted' }, t('loops.notMeasured')),
      countFacts(counts, context),
      counts.loops === 0
        ? el('p', { class: 'muted' }, t('loops.none'))
        : table(
            t('loops'),
            [
              t('started'),
              t('loops.agent'),
              t('loops.said'),
              t('outcome'),
              t('source.issue'),
              t('cost')
            ],
            loops.map((loop) => [
              button(
                `loop:${loop.loopId}`,
                loop.startedAt === null ? loop.loopId : values.time(loop.startedAt),
                () => open(loop.loopId),
                'link'
              ),
              loop.agent ?? t('unknown'),
              endText(context, loop.state, loop.ended),
              outcomeText(context, loop.outcome),
              loop.issueId ?? t('none'),
              costText(context, loop.cost)
            ])
          ),
      pageButtons(
        'loops',
        { offset, pageSize, shown: loops.length, count: counts.loops },
        { t, turnPage }
      )
    ),
    comparison(data.comparison, context),
    ...(data.recommendations && data.recommendations.length > 0
      ? [recommendationsSection(data.recommendations, context)]
      : []),
    ...(data.policyCandidates && data.policyCandidates.length > 0
      ? [
          candidatesSection(
            data.policyCandidates,
            context,
            new Set(
              (data.pairedRuns ?? [])
                .filter(
                  (run) =>
                    !(data.comparisons ?? []).some((comparison) => comparison.runId === run.runId)
                )
                .map((run) => run.candidateDigest)
            )
          )
        ]
      : []),
    ...(data.pairedRuns?.length > 0 || data.comparisons?.length > 0
      ? [pairedSection(data.pairedRuns, data.comparisons, context)]
      : [])
  ]
}

const countOf = (value, { t }) => (value === null ? t('unknown') : String(value))

function detailFacts({ details, answers }, context) {
  const { t, values } = context
  const { total, roles, policy, interventions, omitted, attempts } = details
  const { limitsLoosened, resultChosen } = interventions
  const withoutDetails = omitted.attempts + omitted.iterations
  return [
    [
      t('duration'),
      values.duration(details.endedAt === null ? null : details.endedAt - details.startedAt)
    ],
    [
      t('loops.goal'),
      named(context, `loops.goal.${details.objective.class}`, details.objective.class)
    ],
    [t('loops.signals'), t('loops.signalCounts', details.objective.signals)],
    [
      t('loops.policy'),
      policy.edited
        ? `${policyText(context, policy)} · ${t('loops.edited')}`
        : policyText(context, policy)
    ],
    [t('loops.agent'), `${roles.worker.agent} · ${roles.worker.model ?? t('loops.modelUnknown')}`],
    roles.otherWorkers !== false && [
      t('loops.otherAgents'),
      roles.otherWorkers === null ? t('unknown') : t('loops.yes')
    ],
    policy.agents?.critic && [
      t('loops.critic'),
      `${policy.agents.critic.agent}${policy.agents.critic.model ? ` · ${policy.agents.critic.model}` : ''}`
    ],
    roles.judge && [t('loops.judge'), roles.judge],
    [t('loops.iterations'), String(details.iterations)],
    ...Object.entries(attempts).map(([name, count]) => [
      named(context, `loops.attempt.${name}`, name),
      String(count)
    ]),
    withoutDetails > 0 && [t('loops.withoutDetails'), String(withoutDetails)],
    [t('cost'), costText(context, total.cost)],
    total.assumedMicros > 0 && [
      t('loops.assumed'),
      amountText(context, 'usd-micros', total.assumedMicros)
    ],
    [t('loops.active'), values.duration(total.activeMs)],
    [t('loops.waiting'), values.duration(total.waitingMs)],
    [t('loops.restores'), countOf(details.restores, context)],
    details.races.total !== null &&
      details.races.total > 0 && [
        t('loops.races'),
        details.races.applied === null
          ? String(details.races.total)
          : `${details.races.total} · ${t('loops.racesApplied', { count: details.races.applied })}`
      ],
    details.decisions.usageLimitWaits !== null &&
      details.decisions.usageLimitWaits > 0 && [
        t('loops.usageWaits'),
        String(details.decisions.usageLimitWaits)
      ],
    resultChosen && [
      t('loops.resultChosen'),
      t('loops.checkpoint', { checkpoint: resultChosen.checkpoint })
    ],
    [
      t('loops.questions'),
      answers.median === null
        ? `${details.questions}${answers.unknown > 0 ? ` · ${t('loops.answersUnknown', { count: answers.unknown })}` : ''}`
        : `${details.questions} · ${t('loops.answered', { time: values.duration(answers.median) })}${answers.unknown > 0 ? ` · ${t('loops.answersUnknown', { count: answers.unknown })}` : ''}`
    ],
    [t('loops.notes'), String(interventions.steerNotes)],
    [
      t('loops.limitsRaised'),
      countOf(limitsLoosened && limitsLoosened.personClient + limitsLoosened.other, context)
    ]
  ]
}

function linkSection({ issueKey, issueId, links }, { t, values, link }) {
  const save = (unlinks) => () => {
    const ids = unlinks ? ['loop-note'] : ['loop-issue', 'loop-note']
    if (areValid(...ids)) {
      link(unlinks ? null : textOf('loop-issue'), textOf('loop-note'))
    }
  }
  return el(
    'section',
    { 'aria-label': t('outcomes.linkRun') },
    el('h2', {}, t('outcomes.linkRun')),
    el('p', { class: 'muted' }, t('loops.linkNote')),
    el(
      'div',
      { class: 'fields' },
      field(
        'loop-issue',
        t('loops.issue'),
        el('input', { required: true, pattern: '.*\\S.*', maxlength: 256, value: issueId })
      ),
      field(
        'loop-note',
        t('outcomes.why'),
        el('input', { required: true, pattern: '.*\\S.*', maxlength: 500 })
      )
    ),
    el(
      'div',
      { class: 'actions' },
      button('link', t('outcomes.linkRun'), save(false)),
      issueKey ? button('unlink', t('loops.unlink'), save(true)) : null
    ),
    links.length > 0
      ? table(
          t('history'),
          [t('time'), t('source.issue'), t('by'), t('note')],
          links.map(({ at, issueId: linked, by, note }) => [
            values.time(at),
            linked ?? t('none'),
            values.person(by),
            note
          ])
        )
      : null
  )
}

export function loopPage(data, context) {
  const { t, values, back, openIssue } = context
  const { issueKey, issueId, details } = data
  const outcome = outcomeValues(context)
  return [
    el('div', { class: 'actions' }, button('back', t('loops.back'), back)),
    el(
      'section',
      { 'aria-label': t('loops.one') },
      heading(t('loops.one')),
      data.isUnreadable ? el('p', {}, t(details ? 'loops.staleRecord' : 'loops.noRecord')) : null,
      facts([
        [t('outcome'), outcomeText(context, data.outcome)],
        data.laterProblem && [t('outcomes.laterProblems'), t('outcomes.yes')],
        [t('loops.said'), endText(context, data.state, data.ended)],
        [
          t('source.issue'),
          data.hasIssuePage
            ? button('issue', issueId, () => openIssue(issueKey), 'link')
            : (issueId ?? t('none'))
        ],
        [t('taskClass'), outcome.label('task', data.taskClass)],
        [t('risk'), outcome.label('level', data.risk)],
        [t('started'), values.time(data.startedAt)],
        ...(details ? detailFacts(data, context) : [])
      ]),
      details ? el('p', { class: 'muted' }, t('loops.waitingNote')) : null
    ),
    linkSection(data, context)
  ]
}
