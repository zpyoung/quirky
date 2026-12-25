import { button } from './datasets-view.js'
import { detectorValues } from './detector-values.js'
import { el, facts, table } from './element.js'
import { partitionName } from './reviewers-view.js'

const identifier = (value) => el('span', { class: 'identifier' }, value)
const prose = (value) => el('span', { class: 'prose' }, value)

export const placeOf = ({ path, line }) => (line === null ? path : `${path}:${line}`)
const reasonText = ({ t, has }, group, reason) =>
  has(`${group}.${reason}`) ? t(`${group}.${reason}`) : reason

/** Always with its denominator, because a share of nothing isn't zero. */
function shareText({ t, language }, { count, of }) {
  return of === 0
    ? t('noneMeasured')
    : `${count}/${of} (${new Intl.NumberFormat(language, { style: 'percent' }).format(count / of)})`
}

const untilDecided = ({ t }, value, show) =>
  value === null ? t('hiddenUntilDecided') : show(value)

/** Never zero for a reviewer that ran for a time that nobody knows. */
function addedTime(context, { measured, missing }, ms) {
  return measured === 0
    ? context.values.duration(missing === 0 ? 0 : null)
    : detectorValues(context).time({ ms, measured, missing })
}

function endings(context, { completed, planned, incomplete, notRun = 0 }) {
  const { t } = context
  return [
    `${completed}/${planned}`,
    ...incomplete.map(({ reason, count }) => `${reasonText(context, 'ending', reason)}: ${count}`),
    ...(notRun > 0 ? [`${t('notRun')}: ${notRun}`] : [])
  ].join(' · ')
}

export function findingFacts(finding, { t }) {
  const { severity, expected, observed, reproduction, evidence, located } = finding
  return [
    [t('place'), identifier(placeOf(finding))],
    [t('severity'), t(`level.${severity}`)],
    [t('expected'), expected],
    [t('observed'), observed],
    [t('reproduction'), reproduction ?? t('none')],
    [t('evidence'), evidence.map(placeOf).join(', ') || t('none')],
    !located && [t('warning'), t('notLocated')]
  ]
}

/** @type {[string, (context: any, metrics: any) => string][]} */
const METRICS = [
  ['recall', (context, { recall }) => shareText(context, recall)],
  [
    'recallWithIncomplete',
    (context, { recallWithIncomplete }) => shareText(context, recallWithIncomplete)
  ],
  ['precision', (context, { precision }) => shareText(context, precision)],
  [
    'cleanFalsePositives',
    (context, { cleanFalsePositives }) =>
      untilDecided(context, cleanFalsePositives, (share) => shareText(context, share))
  ],
  [
    'recallBySeverity',
    (context, { recallBySeverity }) =>
      recallBySeverity
        .map(
          ({ severity, recall }) =>
            `${context.t(`level.${severity}`)}: ${shareText(context, recall)}`
        )
        .join(' · ') || context.t('noneMeasured')
  ],
  ['severityAgreed', (context, { severityAgreed }) => shareText(context, severityAgreed)],
  [
    'recallByRepeat',
    (context, { recallByRepeat }) =>
      recallByRepeat
        ? `${shareText(context, recallByRepeat.lowest)} – ${shareText(context, recallByRepeat.highest)}`
        : context.t('noneMeasured')
  ],
  [
    'unsteadyDefects',
    (context, { unsteadyDefects }) =>
      unsteadyDefects ? shareText(context, unsteadyDefects) : context.t('noneMeasured')
  ],
  ['falseAlarms', (_context, { falseAlarms }) => String(falseAlarms)],
  ['undecided', (context, { unresolved }) => untilDecided(context, unresolved, String)],
  ['duplicates', (context, { duplicates }) => untilDecided(context, duplicates, String)],
  ['newDefects', (_context, { newDefects }) => String(newDefects)],
  ['reviewsDone', (context, metrics) => endings(context, metrics)],
  [
    'reviewTime',
    ({ values, t }, { time }) =>
      time.medianMs === null
        ? t('noneMeasured')
        : `${values.duration(time.medianMs)} (${values.duration(time.minMs)} – ${values.duration(time.maxMs)})`
  ],
  ['cost', ({ values }, { spend }) => values.totalWithQuality(spend)]
]

function metricsTable(name, arms, metricsOf, context) {
  const { t } = context
  return table(
    name,
    [t('measure'), ...arms.map((arm) => arm.name)],
    METRICS.map(([key, show]) => [
      t(`metric.${key}`),
      ...arms.map((arm) => show(context, metricsOf(arm)))
    ]),
    name
  )
}

function planSection({ experiment, plan }, { t, values }) {
  const { budget, change, eligible, repeats, rubric } = plan
  const { maxSpend } = budget
  return el(
    'section',
    { 'aria-label': t('plan') },
    el('h2', {}, t('plan')),
    facts([
      [t('partition'), partitionName(t, experiment.purpose)],
      change && [t('oneChange'), `${t(`setting.${change.setting}`)}. ${change.why}`],
      eligible && [t('eligibleCases'), `${eligible.families.join(', ')}. ${eligible.why}`],
      [t('repeats'), String(repeats)],
      [
        t('budget'),
        t('budgetText', {
          reviews: budget.maxReviews,
          minutes: budget.minutesPerReview,
          spend: maxSpend ? values.total({ totals: [maxSpend] }) : t('noSpend')
        })
      ],
      [t('rubric'), t('rubricText', rubric)],
      [t('source'), experiment.source ?? t('newSessions')],
      [t('planDigest'), identifier(experiment.planDigest)],
      experiment.approvedAt !== null && [
        t('approved'),
        `${values.person(experiment.approvedBy)} · ${values.time(experiment.approvedAt)}`
      ]
    ]),
    table(
      t('reviewers'),
      ['reviewer', 'agent', 'model', 'effort', 'tools', 'skills', 'prompt'].map((key) => t(key)),
      plan.arms.map((arm) => [
        arm.name,
        arm.agent,
        arm.model,
        arm.effort,
        arm.tools.join(', '),
        arm.skills.map(({ name, revision }) => `${name} (${revision})`).join(', ') || t('none'),
        prose(arm.prompt)
      ])
    )
  )
}

function progressSection({ experiment, results }, context) {
  const { t, approve, stop, decide } = context
  const { state, refusals, planned, done, stopReason } = experiment
  const name = { 'aria-label': t('progress') }
  const heading = el('h2', {}, t(`comparison.${state}`))
  if (state === 'refused') {
    return el(
      'section',
      name,
      heading,
      el('p', {}, t('refusedNote')),
      el(
        'ul',
        {},
        refusals.map((reason) => el('li', {}, reasonText(context, 'refusal', reason)))
      ),
      el('p', { class: 'muted' }, t('refusedLater'))
    )
  }
  if (state === 'planned') {
    return el(
      'section',
      name,
      heading,
      el('p', {}, t('approveNote', { count: planned })),
      experiment.runner === 'sessions'
        ? el(
            'ul',
            {},
            ['live.account', 'live.limits', 'live.reach'].map((key) => el('li', {}, t(key)))
          )
        : null,
      el('div', { class: 'actions' }, button('approve', t('approve'), approve))
    )
  }
  return el(
    'section',
    name,
    heading,
    el('p', {}, t('progressText', { done, count: planned })),
    stopReason ? el('p', {}, reasonText(context, 'stopped', stopReason)) : null,
    state === 'approved' && stopReason ? el('p', {}, t('stoppingNote')) : null,
    state === 'approved' && !stopReason
      ? el('div', { class: 'actions' }, button('stop', t('stopReviews'), stop, 'destructive'))
      : null,
    results.ended && results.undecided > 0
      ? [
          el('p', {}, t('undecidedNote', { count: results.undecided })),
          el('div', { class: 'actions' }, button('decide', t('decideFindings'), decide))
        ]
      : null
  )
}

/** An average for each round, with its range and how many issue families nobody measured. */
function perRoundText({ t }, amount, show, showLimit = show) {
  if (!amount || amount.estimate === null) {
    return t('unknown')
  }
  const { estimate, low, high, units, exactUnits } = amount
  // An unknown value leaves no range either, however many cases there are.
  if (exactUnits < units) {
    return `${show(estimate)} ${t('panel.knownFor', { count: exactUnits, total: units })}`
  }
  return low === null || high === null
    ? t('panel.withoutRange', { value: show(estimate) })
    : t('panel.withRange', {
        value: show(estimate),
        low: showLimit(Math.max(0, low)),
        high: showLimit(high)
      })
}

function costPerRound(context, { cost }) {
  const { total, totalWithQuality } = context.values
  const plain = (micros) => total({ totals: [{ currency: cost.currency, micros }] })
  const estimated = (micros) =>
    totalWithQuality({ totals: [{ currency: cost.currency, micros }], quality: 'estimated' })
  return perRoundText(context, cost, cost?.quality === 'estimated' ? estimated : plain, plain)
}
const timePerRound = (context, { timeMs }) => perRoundText(context, timeMs, context.values.duration)

const doubtsText = ({ t }, { doubts, counts }) =>
  doubts.length > 0
    ? `${t('panel.inconclusive')} ${doubts.map((doubt) => t(`panel.doubt.${doubt}`, counts)).join(' ')}`
    : t('panel.observed')

function panelGroups(groups, title, context) {
  const { t, has } = context
  const show = detectorValues(context)
  const change = (before, after) => t('panel.change', { before, after })
  const nameOf = (key, value) => (has(`${key}.${value}`) ? t(`${key}.${value}`) : t('unknown'))
  const name = `${title}: ${t('panel.byGroup')}`
  return table(
    name,
    [
      t('taskClass'),
      t('risk'),
      t('metric.recall'),
      t('metric.falseAlarms'),
      t('panel.onlyAdded'),
      t('panel.costPerRound'),
      t('panel.timePerRound'),
      t('status')
    ],
    groups.map((group) => [
      nameOf('task', group.taskClass),
      nameOf('level', group.risk),
      change(shareText(context, group.smaller.recall), shareText(context, group.larger.recall)),
      change(group.smaller.falseAlarms, group.larger.falseAlarms),
      show.share(group.onlyAdded),
      costPerRound(context, group.perRound),
      timePerRound(context, group.perRound),
      prose(doubtsText(context, group))
    ]),
    t('panel.byGroup')
  )
}

/** Whether one more reviewer was worth it, or why this comparison can't say. */
export function panelSection(
  { smaller, larger, added, counts, doubts, groups },
  { name: addedName, timed },
  context
) {
  const { t, values } = context
  const show = detectorValues(context)
  const title = t('panel.title', { smaller: smaller.size, larger: larger.size })
  const both = (valueOf) => [valueOf(smaller), valueOf(larger)]
  return el(
    'section',
    { 'aria-label': title },
    el('h3', {}, title),
    el(
      'p',
      {},
      el('strong', {}, t(doubts.length > 0 ? 'panel.inconclusive' : 'panel.observed')),
      ` ${doubts.map((doubt) => t(`panel.doubt.${doubt}`, counts)).join(' ')}`
    ),
    el('p', { class: 'muted' }, t('panel.note', { added: addedName })),
    table(
      title,
      [t('measure'), ...both(({ size }) => t('panel.reviewers', { count: size }))],
      [
        [t('metric.recall'), ...both(({ recall }) => shareText(context, recall))],
        [
          t('metric.cleanFalsePositives'),
          ...both(({ cleanFalsePositives }) =>
            untilDecided(context, cleanFalsePositives, (share) => shareText(context, share))
          )
        ],
        [t('metric.falseAlarms'), ...both(({ falseAlarms }) => String(falseAlarms))],
        [t('cost'), ...both(({ spend }) => values.totalWithQuality(spend))]
      ]
    ),
    facts([
      [t('comparedRounds'), shareText(context, added.pairs)],
      [t('panel.onlyAdded'), show.share(added.onlyAdded)],
      [t('addedFalseAlarms'), String(added.addedFalseAlarms)],
      [t('addedTime'), addedTime(context, timed, added.addedTimeMs)],
      [t('addedCost'), values.totalWithQuality(added.addedSpend)],
      [t('panel.costPerCatch'), show.perCatch(added.perCatch)],
      [t('panel.costPerRound'), costPerRound(context, added.perRound)],
      [t('panel.timePerRound'), timePerRound(context, added.perRound)]
    ]),
    el('p', { class: 'muted' }, t('panel.perRoundNote')),
    groups.length > 1 ? panelGroups(groups, title, context) : null
  )
}

function resultsSection({ experiment, plan, results, unknownTimes, addedTimes }, context) {
  const timedOf = (id) => addedTimes.find(({ armId }) => armId === id)
  const { t, values } = context
  const { arms, combinations, panels, counts, exploratory } = results
  const nameOf = (armId) => arms.find((arm) => arm.armId === armId)?.name ?? armId
  return el(
    'section',
    { 'aria-label': t('results') },
    el('h2', {}, t('results')),
    exploratory
      ? el('p', {}, el('strong', {}, t('exploratory')), ` ${t('exploratoryNote', counts)}`)
      : null,
    experiment.runner === 'recorded' ? el('p', {}, t('recordedNote')) : null,
    unknownTimes > 0 ? el('p', {}, t('unknownTimes', { count: unknownTimes })) : null,
    el('p', { class: 'muted' }, t('resultsNote')),
    metricsTable(t('allCases'), arms, ({ all }) => all, context),
    plan.eligible
      ? metricsTable(t('eligibleCases'), arms, ({ eligible }) => eligible, context)
      : null,
    combinations.flatMap((item) => [
      el('h3', {}, t('together', { base: nameOf(item.baseId), added: nameOf(item.addedId) })),
      el('p', { class: 'muted' }, t('togetherNote')),
      facts([
        [t('comparedRounds'), shareText(context, item.pairs)],
        [t('uniqueDefects'), String(item.uniqueDefects)],
        [t('addedCatches'), String(item.addedCatches)],
        [t('sharedCatches'), String(item.sharedCatches)],
        [t('addedFalseAlarms'), String(item.addedFalseAlarms)],
        [t('addedTime'), addedTime(context, timedOf(item.addedId), item.addedTimeMs)],
        [t('addedCost'), values.totalWithQuality(item.addedSpend)]
      ])
    ]),
    panels.map((panel) => {
      const { addedId } = panel
      return panelSection(panel, { name: nameOf(addedId), timed: timedOf(addedId) }, context)
    })
  )
}

export function pageButtons(name, { offset, pageSize, shown, count }, { t, turnPage }) {
  return count > shown
    ? el(
        'div',
        { class: 'actions' },
        el(
          'span',
          { class: 'muted' },
          t('shownRange', { from: offset + 1, to: offset + shown, count })
        ),
        offset > 0 ? button(`${name}-previous`, t('previous'), () => turnPage(-1)) : null,
        offset + pageSize < count ? button(`${name}-next`, t('next'), () => turnPage(1)) : null
      )
    : null
}

function casesSection({ cases, caseCount, offset, pageSize, plan }, context) {
  const { t, values, openTask } = context
  const paged = { offset, pageSize, shown: cases.length, count: caseCount }
  return el(
    'section',
    { 'aria-label': t('byCase') },
    el('h2', {}, t('byCase')),
    table(
      t('byCase'),
      [
        'case',
        'label',
        'eligible',
        'reviewer',
        'metric.recall',
        'metric.falseAlarms',
        'metric.reviewsDone',
        'medianDuration',
        'cost',
        'metric.undecided'
      ].map((key) => t(key)),
      cases.flatMap((item) =>
        item.arms.map((arm, index) => [
          index === 0
            ? button(`task:${item.taskId}`, item.title, () => openTask(item.taskId), 'link')
            : '',
          index === 0 ? t(`label.${item.label}`) : '',
          index === 0 ? t(item.eligible ? 'yes' : 'no') : '',
          plan.arms.find(({ id }) => id === arm.armId)?.name ?? arm.armId,
          item.label === 'defect' || arm.recall.of > 0 ? shareText(context, arm.recall) : '–',
          String(arm.falseAlarms),
          endings(context, arm),
          arm.medianMs === null ? t('noneMeasured') : values.duration(arm.medianMs),
          values.totalWithQuality(arm.spend),
          index === 0 ? String(item.undecided) : ''
        ])
      )
    ),
    pageButtons('cases', paged, context)
  )
}

export function comparisonResults(data, context) {
  const { t, back } = context
  return [
    el('div', { class: 'actions' }, button('back', t('backToReviewers'), back)),
    el('h1', { tabindex: -1, 'data-focus': 'heading' }, data.experiment.name),
    progressSection(data, context),
    data.results?.ended ? resultsSection(data, context) : null,
    data.results?.ended ? casesSection(data, context) : null,
    planSection(data, context)
  ].filter(Boolean)
}

function reviewCost({ spend }, { t, values }) {
  if (!spend) {
    return t('unavailable')
  }
  const totals = [spend]
  return spend.quality
    ? values.totalWithQuality({ totals, quality: spend.quality })
    : values.total({ totals })
}

export function reviewedCaseResults(data, context) {
  const { t, values, openCase, back } = context
  const { inputs, armNames, defects, reviews, findings, findingCount, offset, pageSize } = data
  const paged = { offset, pageSize, shown: findings.length, count: findingCount }
  return [
    el('div', { class: 'actions' }, button('back', t('backToComparison'), back)),
    el('h1', { tabindex: -1, 'data-focus': 'heading' }, data.title),
    facts([
      [t('label'), t(`label.${data.label}`)],
      [t('sameInput'), inputs.length > 0 ? identifier(inputs.join(', ')) : t('none')]
    ]),
    el('p', { class: 'muted' }, t(inputs.length > 1 ? 'inputsDiffer' : 'inputsMatch')),
    el(
      'div',
      { class: 'actions' },
      button('open-case', t('openCase'), () => openCase(data.caseKey))
    ),
    defects.length > 0
      ? table(
          t('document.defects'),
          ['defect', 'place', 'severity', 'found', 'expected', 'observed'].map((key) => t(key)),
          defects.map((defect) => [
            defect.isRuled ? t('addedByDecision') : identifier(defect.id),
            identifier(placeOf(defect)),
            t(`level.${defect.severity}`),
            t(defect.caught ? 'yes' : 'no'),
            prose(defect.expected),
            prose(defect.observed)
          ]),
          t('document.defects')
        )
      : null,
    table(
      t('reviews'),
      ['repeat', 'reviewer', 'outcome', 'findings', 'duration', 'cost'].map((key) => t(key)),
      reviews.map((review) => [
        String(review.repeat),
        armNames[review.armId],
        review.outcome === 'completed'
          ? t('ending.completed')
          : review.outcome === 'not-run' && !context.has(`ending.${review.reason ?? 'not_run'}`)
            ? t('ending.code_unavailable')
            : reasonText(context, 'ending', review.reason ?? 'not_run'),
        review.findings === null ? t('hiddenUntilDecided') : String(review.findings),
        values.duration(review.durationMs),
        reviewCost(review, context)
      ]),
      t('reviews')
    ),
    el(
      'section',
      { 'aria-label': t('findings') },
      el('h2', {}, t('findings')),
      findings.length === 0 ? el('p', { class: 'muted' }, t('noFindings')) : null,
      findings.map((finding) =>
        el(
          'div',
          { class: 'stage' },
          facts([
            [
              t('decision'),
              `${t(`verdict.${finding.verdict}`)}${finding.decidedBy ? ` (${t(`decidedBy.${finding.decidedBy}`)})` : ''}`
            ],
            ...findingFacts(finding, context),
            [
              t('reportedBy'),
              finding.reports
                ? finding.reports
                    .map(({ armId, repeat }) => `${armNames[armId]} (${repeat})`)
                    .join(', ')
                : t('hiddenUntilDecided')
            ]
          ])
        )
      ),
      pageButtons('findings', paged, context)
    )
  ].filter(Boolean)
}
