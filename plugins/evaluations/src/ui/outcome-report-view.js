import { el, facts, table } from './element.js'

const REVIEWED = ['passed', 'failed', 'unknown']

export function outcomeValues({ t, values }) {
  const perSuccess = (result) => {
    if (result.state === 'no-success') {
      return t('outcomes.noSuccess')
    }
    if (result.state === 'no-cost') {
      return t('outcomes.noCost')
    }
    const amount = values.total({ totals: result.amounts })
    return result.state === 'final' ? amount : t('outcomes.notFinal', { amount })
  }
  return {
    perSuccess,
    outcome: ({ state, reason }) =>
      `${t(`outcomes.state.${state}`)}: ${t(`outcomes.reason.${reason}`)}`,
    label: (kind, value) => (value === null ? t('outcomes.notRecorded') : t(`${kind}.${value}`))
  }
}

function measureCards({ measures }, { t, values }) {
  const { issues, outcomes, perSuccess, cost, autonomy, reliability, duration } = measures
  const outcome = outcomeValues({ t, values })
  const card = (name, value, ...notes) =>
    el(
      'div',
      {},
      el('dt', {}, name),
      el('dd', { class: 'value' }, value),
      notes.filter(Boolean).map((note) => el('dd', { class: 'muted' }, note))
    )
  return el(
    'dl',
    { class: 'measures' },
    card(
      t('outcomes.confirmed'),
      t('outcomes.of', { count: outcomes.confirmed, total: issues }),
      t('outcomes.stateCounts', outcomes),
      measures.qualityBar && t(`outcomes.bar.${measures.qualityBar}`)
    ),
    card(
      t('outcomes.costPerSuccess'),
      outcome.perSuccess(perSuccess),
      cost.unpriced > 0 && t('outcomes.missingCharges', { count: cost.unpriced }),
      outcomes.pending + outcomes.unknown > 0 &&
        t('outcomes.unresolved', { count: outcomes.pending + outcomes.unknown })
    ),
    card(
      t('outcomes.deliveryCost'),
      values.total(cost),
      cost.priced > 0 && t(`quality.${cost.quality}`),
      t('outcomes.deliveryCostNote')
    ),
    card(
      t('outcomes.autonomy'),
      autonomy.counted === 0
        ? t('unknown')
        : t('outcomes.of', { count: autonomy.untouched, total: autonomy.counted }),
      t('outcomes.autonomyNote'),
      autonomy.uncounted > 0 && t('outcomes.autonomyUnknown', { count: autonomy.uncounted })
    ),
    card(
      t('outcomes.firstAttempt'),
      t('outcomes.of', { count: reliability.firstAttempt, total: outcomes.confirmed }),
      t('outcomes.attempts', { count: reliability.attempts, stopped: reliability.stopped })
    ),
    card(
      t('outcomes.timeToDelivery'),
      values.duration(duration.medianMs),
      t('outcomes.timed', { count: duration.measured, total: duration.delivered })
    )
  )
}

function spendApart({ experiments, elsewhere, later, human, extraCharges }, { t, values }) {
  const outcome = outcomeValues({ t, values })
  const counted = (count, cost) => `${values.totalWithQuality(cost)} · ${count}`
  const extended = ({ cost, perSuccess }) =>
    t('outcomes.extended', { total: values.total(cost), each: outcome.perSuccess(perSuccess) })
  return facts([
    ...extraCharges.map(({ kind, count, cost }) => [
      t('outcomes.included', { kind: t(`outcomes.charge.${kind}`) }),
      counted(count, cost)
    ]),
    experiments.count > 0 && [
      t('outcomes.experimentCost'),
      counted(experiments.count, experiments.cost)
    ],
    experiments.allocated && [t('outcomes.withExperiments'), extended(experiments.allocated)],
    elsewhere.experiments.count > 0 && [
      t('outcomes.otherExperiments'),
      counted(elsewhere.experiments.count, elsewhere.experiments.cost)
    ],
    elsewhere.unlinked.runs > 0 && [
      t('outcomes.unlinkedCost'),
      counted(elsewhere.unlinked.runs, elsewhere.unlinked.cost)
    ],
    elsewhere.orphaned.count > 0 && [
      t('outcomes.orphanedCharges'),
      counted(elsewhere.orphaned.count, elsewhere.orphaned.cost)
    ],
    later.runs + later.cost.priced + later.cost.unpriced > 0 && [
      t('outcomes.laterWork'),
      counted(later.runs, later.cost)
    ],
    [
      t('outcomes.humanMinutes'),
      human.minutes === null
        ? t('outcomes.notRecorded')
        : t('outcomes.minutesRecorded', {
            minutes: human.minutes,
            count: human.recorded,
            total: human.recorded + human.missing
          })
    ],
    human.withLabour && [t('outcomes.withLabour'), extended(human.withLabour)]
  ])
}

function qualityFacts({ quality }, { t }) {
  const verdicts = (counts) => REVIEWED.map((name) => `${t(name)}: ${counts[name]}`).join(' · ')
  const problems = Object.entries(quality.problems)
  return facts([
    [t('outcomes.delivered'), String(quality.delivered)],
    [t('checks'), verdicts(quality.checks)],
    [t('outcomes.review'), verdicts(quality.review)],
    [
      t('outcomes.problems'),
      problems.length === 0
        ? t('outcomes.noProblemRecorded')
        : problems.map(([fact, count]) => `${t(`outcomes.fact.${fact}`)}: ${count}`).join(' · ')
    ],
    quality.laterProblems > 0 && [t('outcomes.laterProblems'), String(quality.laterProblems)]
  ])
}

function breakdownTable(title, groups, count, name, { t, values }) {
  const outcome = outcomeValues({ t, values })
  const hasBar = groups.some(({ qualityBar }) => qualityBar !== null)
  return el(
    'section',
    { 'aria-label': title },
    el('h3', {}, title),
    table(
      title,
      [
        t('outcomes.group'),
        t('outcomes.issues'),
        t('outcomes.state.confirmed'),
        t('outcomes.state.failed'),
        t('outcomes.state.pending'),
        t('outcomes.state.unknown'),
        ...(hasBar ? [t('outcomes.qualityBar')] : []),
        t('outcomes.costPerSuccess'),
        t('outcomes.deliveryCost'),
        t('outcomes.autonomy'),
        t('outcomes.timeToDelivery')
      ],
      groups.map((group) => [
        name(group),
        String(group.issues),
        ...['confirmed', 'failed', 'pending', 'unknown'].map((state) =>
          String(group.outcomes[state])
        ),
        ...(hasBar ? [group.qualityBar ? t(`outcomes.bar.${group.qualityBar}`) : ''] : []),
        outcome.perSuccess(group.perSuccess),
        values.totalWithQuality(group.cost),
        group.autonomy.counted === 0
          ? t('unknown')
          : t('outcomes.of', { count: group.autonomy.untouched, total: group.autonomy.counted }),
        values.duration(group.duration.medianMs)
      ])
    ),
    groups.length < count
      ? el('p', { class: 'muted' }, t('outcomes.groupsShown', { shown: groups.length, count }))
      : null
  )
}

/** The same figures in the Overview and under Outcomes. */
export function outcomeReport(report, rule, { t, values }) {
  const context = { t, values }
  const outcome = outcomeValues(context)
  if (report.measures.issues === 0) {
    return [el('p', { class: 'muted' }, t('outcomes.noIssues')), spendApart(report, context)]
  }
  const revisionName = (group) =>
    group.key === null
      ? t('outcomes.severalRevisions')
      : `${group.pipelineName ?? ''} ${group.digest ? values.revision(group) : group.key}`
  return [
    el(
      'p',
      { class: 'muted' },
      t('outcomes.ruleInUse', { version: rule.version, days: rule.windowDays })
    ),
    measureCards(report, context),
    el('p', { class: 'muted' }, t('outcomes.mergeNote')),
    el('h3', {}, t('outcomes.quality')),
    qualityFacts(report, context),
    el('h3', {}, t('outcomes.spendApart')),
    spendApart(report, context),
    table(
      t('outcomes.progress'),
      [
        t('outcomes.progress'),
        t('outcomes.issues'),
        t('outcomes.state.confirmed'),
        t('outcomes.withoutWorker'),
        t('outcomes.deliveryCost')
      ],
      report.progress.map(({ stage, issues, outcomes, runsWithoutWorker, cost }) => [
        t(`outcomes.progress.${stage}`),
        String(issues),
        String(outcomes.confirmed),
        String(runsWithoutWorker),
        values.totalWithQuality(cost)
      ])
    ),
    table(
      t('outcomes.reasons'),
      [t('outcomes.reasons'), t('outcomes.issues')],
      report.reasons.map(({ name, count }) => {
        const [state, reason] = name.split(':')
        return [outcome.outcome({ state, reason }), String(count)]
      })
    ),
    breakdownTable(
      t('outcomes.byRevision'),
      report.byRevision.groups,
      report.byRevision.count,
      revisionName,
      context
    ),
    breakdownTable(
      t('outcomes.byTaskClass'),
      report.byTaskClass.groups,
      report.byTaskClass.count,
      ({ key }) => outcome.label('task', key),
      context
    ),
    breakdownTable(
      t('outcomes.byRisk'),
      report.byRisk.groups,
      report.byRisk.count,
      ({ key }) => outcome.label('level', key),
      context
    )
  ]
}

export function outcomesInOverview({ outcomes, observedRuns }, { t, values, openOutcomes }) {
  if (!outcomes || observedRuns === 0) {
    return null
  }
  const { report, rule, tracking } = outcomes
  return el(
    'section',
    { 'aria-label': t('outcomes.title') },
    el('h2', {}, t('outcomes.title')),
    report
      ? [
          el('p', { class: 'muted' }, t('outcomes.overviewNote')),
          tracking ? null : el('p', { class: 'muted' }, t('outcomes.pausedNote')),
          outcomeReport(report, rule, { t, values })
        ].flat()
      : el('p', { class: 'muted' }, t('outcomes.offNote')),
    el(
      'div',
      { class: 'actions' },
      el(
        'button',
        { type: 'button', 'data-focus': 'outcomes', onclick: openOutcomes },
        t(report ? 'outcomes.openIssues' : 'outcomes.setUp')
      )
    )
  )
}
