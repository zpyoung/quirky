import { button } from './datasets-view.js'
import { el, facts, table } from './element.js'
import { conditionText } from './experiment-view.js'
import { pageButtons } from './reviewer-results-view.js'

const known = ({ t, has }, key, fallback) => (has(key) ? t(key) : fallback)
const measureName = (context, id) => known(context, `experiments.metric.${id}`, id)
const heading = (text) => el('h1', { tabindex: -1, 'data-focus': 'heading' }, text)

function amount({ values, language }, { unit }, value) {
  if (unit === 'usd-micros') {
    return values.total({ totals: [{ currency: 'USD', micros: value }] })
  }
  if (unit === 'ms') {
    return values.duration(value)
  }
  const number = (options) =>
    new Intl.NumberFormat(language, { maximumFractionDigits: 1, ...options }).format(value)
  return unit === 'share' ? number({ style: 'percent' }) : `${number({})} ${unit}`
}

/** Always with how sure it is. A value that nobody measured is unknown, never zero. */
function measured(context, metric, measurement) {
  const { t } = context
  if (!measurement || measurement.value === null) {
    return t('unknown')
  }
  const { value, low, high } = measurement
  const show = (number) => amount(context, metric, number)
  if (low === null && high === null) {
    return t('tradeoffs.noRange', { value: show(value) })
  }
  if (low === null || high === null) {
    return high === null
      ? t('tradeoffs.fromLow', { value: show(value), low: show(low) })
      : t('tradeoffs.toHigh', { value: show(value), high: show(high) })
  }
  return low === high
    ? show(value)
    : t('tradeoffs.range', { value: show(value), low: show(low), high: show(high) })
}

function limitText(context, metric) {
  const key = metric.direction === 'maximize' ? 'tradeoffs.atLeast' : 'tradeoffs.atMost'
  return context.t(key, {
    metric: measureName(context, metric.id),
    value: amount(context, metric, metric.limit)
  })
}

function evidenceText({ t }, { nature, origin }) {
  return t(nature === 'simulated' ? 'tradeoffs.simulated' : `tradeoffs.${origin}`)
}

/** A kind of task or a risk that this panel doesn't know goes by its ID. */
export const taskName = (context, taskClass) =>
  taskClass ? known(context, `task.${taskClass}`, taskClass) : context.t('unknown')
export const riskName = (context, risk) =>
  risk ? known(context, `level.${risk}`, risk) : context.t('unknown')

const workName = (context, { taskClass, risk }) =>
  context.t('tradeoffs.work', {
    task: taskName(context, taskClass),
    risk: riskName(context, risk)
  })

function casesText({ t }, { partition, dataset }) {
  const name = t(`partition.${partition}`)
  // a search isn't told which set it gets
  return dataset && partition !== 'development'
    ? `${name} · ${t('tradeoffs.caseSet', { number: dataset.revision })}`
    : name
}

/** Reasons don't say which metric or condition they are about, so that goes first. */
function reasonLine(context, { metrics, constraints = [] }, reason) {
  const { subject } = reason
  const text = context.reasonText(reason)
  if (constraints.includes(subject)) {
    return `${conditionText(context, subject)}: ${text}`
  }
  return metrics.some(({ id }) => id === subject)
    ? `${measureName(context, subject)}: ${text}`
    : text
}

function standingLines(context, data, row) {
  const { t, reasonText } = context
  const { standing, reasons, beatenBy, withdrawal } = row
  switch (standing) {
    case 'frontier':
      return [t('tradeoffs.best')]
    case 'dominated':
      return beatenBy.map(
        ({ name, better }) =>
          `${t('tradeoffs.beatenBy', { name })} (${better.map((id) => measureName(context, id)).join(', ')})`
      )
    case 'infeasible':
      return reasons.map((reason) => {
        const metric = data.metrics.find(({ id }) => id === reason.subject)
        return reason.code === 'limit_failed' && metric?.category === 'quality'
          ? `${t('tradeoffs.belowFloor')} (${limitText(context, metric)})`
          : t('tradeoffs.ruledOut', { reason: reasonLine(context, data, reason) })
      })
    case 'withdrawn':
      return [
        t('tradeoffs.withdrawn', {
          reason: withdrawal
            ? t(`tradeoffs.${withdrawal.kind}`)
            : reasonText({ code: 'withdrawn', subject: null })
        }),
        ...(withdrawal?.note ? [withdrawal.note] : [])
      ]
    case 'inconclusive':
      return [
        t('tradeoffs.notEnough'),
        ...reasons.map((reason) => reasonLine(context, data, reason))
      ]
    default:
      return [
        t('tradeoffs.notComparable', {
          reason: reasons
            .map((reason) =>
              reason.code === 'basis_mismatch'
                ? known(context, `tradeoffs.other.${reason.subject}`, reasonText(reason))
                : reasonText(reason)
            )
            .join(', ')
        })
      ]
  }
}

function resultCell(context, data, row) {
  const { t, choose, withdraw } = context
  const { name, isBaseline, canChoose, tiedWith, unclearAgainst, standing, configuration } = row
  const lines = [
    ...standingLines(context, data, row),
    ...(tiedWith.length > 0 ? [t('tradeoffs.tiedWith', { names: tiedWith.join(', ') })] : []),
    ...(unclearAgainst.length > 0
      ? [t('tradeoffs.unclear', { names: unclearAgainst.join(', ') })]
      : [])
  ]
  const actions = [
    canChoose
      ? button(`choose:${configuration}`, t('tradeoffs.choose'), () => choose(configuration))
      : null,
    withdraw && !isBaseline && standing !== 'withdrawn'
      ? button(
          `withdraw:${configuration}`,
          t('tradeoffs.withdraw'),
          () => withdraw({ kind: 'candidate-withdrawn', subject: configuration, name }),
          'destructive'
        )
      : null
  ].filter(Boolean)
  return [
    ...lines.map((line) => el('div', { class: 'prose' }, line)),
    actions.length > 0 ? el('div', { class: 'actions' }, actions) : null
  ].filter(Boolean)
}

/** What was withdrawn keeps its place and its numbers, struck through. */
const crossed = (row, text) => (row.standing === 'withdrawn' ? el('s', {}, text) : text)

function candidateRows(context, data) {
  const { t, openEntry } = context
  const { metrics, rows } = data
  const hasEffort = metrics.some(({ category }) => category === 'effort')
  const name = t('tradeoffs')
  return table(
    name,
    [
      t('tradeoffs.candidate'),
      t('tradeoffs.result'),
      ...metrics.map(({ id }) => measureName(context, id)),
      ...(hasEffort ? [] : [t('tradeoffs.category.effort')]),
      t('tradeoffs.independentCases')
    ],
    rows.map((row) => {
      const samples = metrics.flatMap(({ id }) => row.measurements[id]?.samples ?? [])
      return [
        [
          crossed(
            row,
            button(
              `entry:${row.configuration}`,
              row.name,
              () => openEntry(row.configuration),
              'link'
            )
          ),
          row.isBaseline ? el('div', { class: 'muted' }, t('tradeoffs.current')) : ''
        ],
        resultCell(context, data, row),
        ...metrics.map((metric) =>
          crossed(row, measured(context, metric, row.measurements[metric.id]))
        ),
        ...(hasEffort ? [] : [t('unknown')]),
        samples.length > 0 ? String(Math.min(...samples)) : t('unknown')
      ]
    })
  )
}

function choiceSection(context, data) {
  const { t, values } = context
  const { candidate, isChoiceOutdated, problems, rows } = data
  const problemText = (reason) =>
    reason.code === 'partition_cannot_choose' && reason.subject === 'development'
      ? t('tradeoffs.developmentOnly')
      : reasonLine(context, data, reason)
  return [
    candidate
      ? el(
          'p',
          {},
          el('strong', {}, t('tradeoffs.chosen', { name: candidate.name })),
          ` ${candidate.namedBy} · ${values.time(candidate.frozenAt)}`
        )
      : null,
    isChoiceOutdated ? el('p', {}, t('tradeoffs.chooseAgain')) : null,
    candidate || rows.some(({ canChoose }) => canChoose)
      ? el('p', { class: 'muted' }, t('tradeoffs.chooseNote'))
      : null,
    !candidate && problems.length > 0
      ? el(
          'div',
          {},
          el('strong', {}, t('tradeoffs.cannotChoose')),
          el(
            'ul',
            {},
            [...new Set(problems.map(problemText))].map((text) => el('li', {}, text))
          )
        )
      : null
  ]
}

function withdrawSection({ t, stopWithdrawing, confirmWithdrawal }, { kind, name }) {
  const note = el('textarea', {
    id: 'withdrawal-note',
    rows: 2,
    maxlength: 2000,
    'data-focus': 'withdrawal-note'
  })
  const title = t('tradeoffs.withdrawConfirm')
  return el(
    'section',
    { 'aria-label': title },
    el('h2', {}, title),
    el(
      'p',
      {},
      t(
        kind === 'provider-drift'
          ? 'tradeoffs.withdrawProvidersQuestion'
          : 'tradeoffs.withdrawQuestion',
        { name }
      )
    ),
    el(
      'div',
      { class: 'fields wide' },
      el('div', {}, el('label', { for: 'withdrawal-note' }, t('tradeoffs.why')), note)
    ),
    el(
      'div',
      { class: 'actions' },
      button('withdraw-confirm', title, () => confirmWithdrawal(note.value.trim()), 'destructive'),
      button('withdraw-cancel', t('cancel'), stopWithdrawing)
    )
  )
}

function conditionsSection(context, data) {
  const { t, values, withdraw } = context
  const { metrics, constraints, minimumUnits, fixedAt, advisories, providers } = data
  const limits = metrics.filter(({ limit }) => limit !== null)
  const tolerances = metrics.filter(({ tolerance }) => tolerance > 0)
  const left = advisories.filter(({ code }) => code === 'category_not_compared')
  return el(
    'section',
    { 'aria-label': t('tradeoffs.conditions') },
    el('h2', {}, t('tradeoffs.conditions')),
    facts([
      [t('partition'), casesText(context, data)],
      [t('tradeoffs.evidence'), evidenceText(context, data)],
      [
        t('tradeoffs.limits'),
        limits.map((metric) => limitText(context, metric)).join(' · ') || t('none')
      ],
      [
        t('tradeoffs.tolerances'),
        tolerances
          .map(
            (metric) =>
              `${measureName(context, metric.id)}: ${amount(context, metric, metric.tolerance)}`
          )
          .join(' · ') || t('none')
      ],
      [t('tradeoffs.required'), constraints.map((id) => conditionText(context, id)).join(', ')],
      [t('tradeoffs.minimumUnits'), String(minimumUnits)],
      [t('tradeoffs.fixedAt'), values.time(fixedAt)],
      left.length > 0 && [
        t('tradeoffs.notCompared'),
        left.map(({ subject }) => t(`tradeoffs.category.${subject}`)).join(', ')
      ]
    ]),
    el(
      'div',
      { class: 'actions' },
      button(
        'withdraw-providers',
        t('tradeoffs.withdrawProviders'),
        () => withdraw({ kind: 'provider-drift', subject: providers, name: '' }),
        'destructive'
      )
    )
  )
}

function evidenceNote(context, { nature, origin }) {
  const { t } = context
  return nature === 'simulated'
    ? el('p', {}, el('strong', {}, t('tradeoffs.simulatedNote')))
    : origin === 'recorded'
      ? el('p', {}, el('strong', {}, t('tradeoffs.recorded')), ` ${t('tradeoffs.recordedNote')}`)
      : null
}

export function tradeoffResults(data, withdrawing, context) {
  const { t, back } = context
  const { offset, pageSize, rows, rowCount, best } = data
  const paged = { offset, pageSize, shown: rows.length, count: rowCount }
  return [
    el('div', { class: 'actions' }, button('back', t('tradeoffs.all'), back)),
    heading(workName(context, data)),
    evidenceNote(context, data),
    best > 1 ? el('p', {}, t('tradeoffs.noWinner')) : null,
    withdrawing ? withdrawSection(context, withdrawing) : null,
    el(
      'section',
      { 'aria-label': t('tradeoffs') },
      choiceSection(context, data),
      candidateRows(context, data),
      pageButtons('tradeoffs', paged, context)
    ),
    conditionsSection(context, data)
  ].filter(Boolean)
}

function resultSection(context, data, result) {
  const { t, values, openExperiment } = context
  const { metrics, row } = data
  const { experimentId, coverage, constraints, reasons, intendedChange } = result
  return el(
    'section',
    { class: 'stage' },
    facts([
      [t('time'), values.time(result.decidedAt)],
      !row.isBaseline && [t('outcome'), t(`tradeoffs.outcome.${result.outcome}`)],
      intendedChange && [t('tradeoffs.change'), intendedChange],
      ...metrics.map((metric) => [
        measureName(context, metric.id),
        measured(context, metric, result.measurements[metric.id])
      ]),
      ...constraints.map(({ id, status }) => [
        conditionText(context, id),
        t(`tradeoffs.constraint.${status}`)
      ]),
      coverage && [
        t('tradeoffs.pairs'),
        t('outcomes.of', { count: coverage.completePairs, total: coverage.plannedPairs })
      ],
      coverage && [t('tradeoffs.independentCases'), String(coverage.units)]
    ]),
    reasons.length > 0
      ? el(
          'ul',
          {},
          reasons.map((reason) => el('li', {}, reasonLine(context, data, reason)))
        )
      : null,
    experimentId
      ? el(
          'div',
          { class: 'actions' },
          button(`experiment:${experimentId}`, t('tradeoffs.openExperiment'), () =>
            openExperiment(experimentId)
          )
        )
      : null
  )
}

/** Every result of one candidate, with the experiment it comes from. */
export function tradeoffEntryResults(data, context) {
  const { t, back } = context
  const { row, parent, results, resultCount } = data
  return [
    el('div', { class: 'actions' }, button('back', t('tradeoffs.backToOne'), back)),
    heading(row.name),
    evidenceNote(context, data),
    facts([
      [t('taskClass'), workName(context, data)],
      [t('tradeoffs.result'), standingLines(context, data, row).join(' ')],
      parent && !row.isBaseline && [t('tradeoffs.derivedFrom'), parent]
    ]),
    el(
      'section',
      { 'aria-label': t('tradeoffs.results') },
      el('h2', {}, t('tradeoffs.results')),
      results.length === 0 ? el('p', { class: 'muted' }, t('tradeoffs.noResult')) : null,
      results.map((result) => resultSection(context, data, result)),
      resultCount > results.length
        ? el(
            'p',
            { class: 'muted' },
            t('tradeoffs.resultsShown', { shown: results.length, count: resultCount })
          )
        : null
    )
  ].filter(Boolean)
}

export function tradeoffList({ frontiers, count }, context) {
  const { t, values, back, open } = context
  const rows = frontiers.map((item) => {
    if (item.isDamaged) {
      return [t('tradeoffs.damaged'), '', '', '', '', '', '']
    }
    return [
      button(
        `tradeoff:${item.frontierId}`,
        workName(context, item),
        () => open(item.frontierId),
        'link'
      ),
      casesText(context, item),
      evidenceText(context, item),
      item.limited.map((metric) => limitText(context, metric)).join(' · ') || t('none'),
      t('outcomes.of', { count: item.best, total: item.candidates }),
      item.candidate ?? (item.isChoiceOutdated ? t('tradeoffs.chooseAgain') : t('none')),
      values.time(item.builtAt)
    ]
  })
  return [
    el('div', { class: 'actions' }, button('back', t('tradeoffs.backToExperiments'), back)),
    heading(t('tradeoffs')),
    el('p', { class: 'muted' }, t('tradeoffs.intro')),
    count === 0
      ? el('p', { class: 'muted' }, t('tradeoffs.none'))
      : table(
          t('tradeoffs'),
          [
            'taskClass',
            'partition',
            'tradeoffs.evidence',
            'tradeoffs.limits',
            'tradeoffs.bestCount',
            'tradeoffs.candidate',
            'tradeoffs.updated'
          ].map((key) => t(key)),
          rows
        ),
    count > frontiers.length
      ? el('p', { class: 'muted' }, t('tradeoffs.resultsShown', { shown: frontiers.length, count }))
      : null
  ].filter(Boolean)
}

/** What someone who may not see results gets, such as a paired phone. */
export function tradeoffCount({ count }, { t, back }) {
  return [
    el('div', { class: 'actions' }, button('back', t('tradeoffs.backToExperiments'), back)),
    heading(t('tradeoffs')),
    facts([[t('tradeoffs'), String(count)]]),
    el('p', { class: 'muted' }, t('datasetsOnDesktop'))
  ]
}
