import { detectorValues } from './detector-values.js'
import { el, facts, table } from './element.js'
import { endings } from './review-values.js'

const LONG_MS = 60_000
const SIGNED = { signDisplay: 'exceptZero' }

/** How this report writes its figures. Whatever nobody measured is said to be so, never zero. */
function figures({ t, language, values }) {
  const number = (value, options) => new Intl.NumberFormat(language, options).format(value)
  const percent = (value, options) =>
    number(value / 100, { style: 'percent', maximumFractionDigits: 1, ...options })
  const minutes = (value, options) =>
    number(value, {
      style: 'unit',
      unit: 'minute',
      unitDisplay: 'short',
      maximumFractionDigits: 1,
      ...options
    })
  // Preparing a record can take a fraction of a second.
  const time = (ms, options = {}) =>
    Math.abs(ms) < LONG_MS
      ? number(ms / 1000, {
          style: 'unit',
          unit: 'second',
          unitDisplay: 'narrow',
          maximumFractionDigits: 1,
          ...options
        })
      : `${options.signDisplay ? (ms < 0 ? '-' : '+') : ''}${values.duration(Math.abs(ms))}`
  const points = (value) => t('behavior.points', { value: number(value, SIGNED) })
  const mean = ({ value, measured }, show, unmeasured = t('behavior.notMeasured')) =>
    value === null
      ? unmeasured
      : measured.count < measured.of
        ? t('behavior.fromRounds', { value: show(value), count: measured.count, of: measured.of })
        : show(value)
  return {
    number,
    percent,
    minutes,
    points,
    signed: (value) => number(value, { ...SIGNED, maximumFractionDigits: 0 }),
    mean,
    addedTime: (added) => mean(added, (ms) => time(ms, SIGNED)),
    difference: ({ estimate, low, high }) =>
      estimate === null
        ? t('behavior.notMeasured')
        : low === null || high === null
          ? points(estimate)
          : t('behavior.pointsBetween', {
              value: number(estimate, SIGNED),
              low: number(low, SIGNED),
              high: number(high, SIGNED)
            }),
    preparation: ({ ms, measured, missing }) =>
      measured === 0
        ? t('behavior.notMeasured')
        : missing === 0
          ? time(ms)
          : t('checks.timePartly', { time: time(ms), count: missing }),
    addedCost: ({ currency, micros, percent: share, quality }) =>
      mean(micros, (value) => {
        const totals = [{ currency, micros: String(value) }]
        return [
          value > 0 ? '+' : '',
          quality ? values.totalWithQuality({ totals, quality }) : values.total({ totals }),
          share.value === null ? '' : ` (${percent(share.value, SIGNED)})`
        ].join('')
      })
  }
}

/** The five that can decide, by the ID they have in the report. */
function criteria(context) {
  const { t } = context
  const { number, percent, minutes, points } = figures(context)
  const higherBy = (key) => (limit) => t(key, { limit: number(limit) })
  const atMost = (show) => (limit) => t('behavior.atMost', { limit: show(limit) })
  return {
    recall: { name: t('metric.recall'), limit: higherBy('behavior.higherThan'), value: points },
    'clean-false-positives': {
      name: t('metric.cleanFalsePositives'),
      limit: higherBy('behavior.higherAtMost'),
      value: points
    },
    time: {
      name: t('behavior.timeWithPreparation'),
      limit: atMost(minutes),
      value: (value) => minutes(value, SIGNED)
    },
    cost: {
      name: t('addedCost'),
      limit: atMost(percent),
      value: (value) => percent(value, SIGNED)
    },
    'wrong-claims': { name: t('behavior.wrongClaims'), limit: atMost(percent), value: percent }
  }
}

/** What the plan says about its records, apart from what Quirky counted itself. */
export function behaviorPlanSection({ arms, behavior }, context) {
  const { t } = context
  const { number, percent, preparation } = figures(context)
  const rules = criteria(context)
  const { cohort, promotion, comparer, extractorVersion, cases, characters } = behavior
  const { minFamilies, maxIncompletePercent, maxAddedCostPercent } = promotion
  return el(
    'section',
    { 'aria-label': t('behavior.records') },
    el('h2', {}, t('behavior.records')),
    el('p', {}, t('behavior.recordsNote', { name: arms[1].name })),
    el('h3', {}, t('behavior.accordingToPlan')),
    facts([
      [t('behavior.madeBy'), t('behavior.comparer', { comparer, version: extractorVersion })],
      [t('behavior.preparation'), preparation(behavior.preparation)],
      [t('behavior.whoReviews'), t(`behavior.cohort.${cohort}`)]
    ]),
    el('h3', {}, t('behavior.counted')),
    facts([
      [t('behavior.casesWithRecord'), `${cases.count}/${cases.of}`],
      [t('behavior.addedToInstructions'), t('behavior.characters', { total: number(characters) })]
    ]),
    el('h3', {}, t('behavior.decidedBefore')),
    facts([
      [rules.recall.name, rules.recall.limit(promotion.minRecallGain)],
      [
        rules['clean-false-positives'].name,
        rules['clean-false-positives'].limit(promotion.maxCleanFalsePositiveRise)
      ],
      [rules.time.name, rules.time.limit(promotion.maxAddedMinutes)],
      [
        rules.cost.name,
        maxAddedCostPercent === null
          ? t('behavior.decidesNothing')
          : rules.cost.limit(maxAddedCostPercent)
      ],
      [rules['wrong-claims'].name, rules['wrong-claims'].limit(promotion.maxWrongClaims)],
      [t('behavior.families'), t('atLeast', { count: number(minFamilies) })],
      [
        t('behavior.incompleteReviews'),
        t('behavior.atMost', { limit: percent(maxIncompletePercent) })
      ]
    ]),
    el('p', { class: 'muted' }, t('behavior.wholeInterval')),
    el('p', {}, t('behavior.changesNothing'))
  )
}

export const scriptedNote = ({ behavior }, { t }) =>
  behavior?.cohort === 'scripted'
    ? el('p', {}, el('strong', {}, t('behavior.scripted')), ` ${t('behavior.scriptedNote')}`)
    : null

/** Both reviewers next to each other, and then what the records changed where both finished. */
function sideBySide({ arms, paired }, context) {
  const { t } = context
  const { number, signed, mean, addedTime, difference, addedCost } = figures(context)
  const { share } = detectorValues(context)
  const unreported = t('behavior.notReported')
  const tokens = (kind) => (arm) => {
    const { reported, [kind]: total } = arm.tokens
    return total === null
      ? unreported
      : t('behavior.tokensReported', { total: number(total), ...reported })
  }
  const extraTokens = (added) => mean(added, signed, unreported)
  const row = (name, show) => [name, ...arms.map(show)]
  return el(
    'section',
    { 'aria-label': t('behavior.sideBySide') },
    el('h3', {}, t('behavior.sideBySide')),
    table(
      t('behavior.eachReviewer'),
      [t('measure'), ...arms.map(({ name }) => name)],
      [
        row(t('metric.recall'), ({ recall }) => share(recall)),
        row(t('metric.precision'), ({ precision }) => share(precision)),
        row(t('metric.cleanFalsePositives'), ({ cleanFalsePositives }) =>
          share(cleanFalsePositives)
        ),
        row(t('behavior.inputTokens'), tokens('input')),
        row(t('behavior.outputTokens'), tokens('output'))
      ],
      t('behavior.eachReviewer'),
      true
    ),
    el('p', { class: 'muted' }, t('behavior.pairedNote', { name: arms[1].name })),
    facts([
      [t('comparedRounds'), `${paired.pairs.count}/${paired.pairs.of}`],
      [
        t('document.defects'),
        t('behavior.gainedLost', { gained: paired.gainedDefects, lost: paired.lostDefects })
      ],
      [
        t('metric.falseAlarms'),
        t('behavior.addedAvoided', {
          added: paired.addedFalseAlarms,
          avoided: paired.avoidedFalseAlarms
        })
      ],
      [t('metric.recall'), difference(paired.recall)],
      [t('metric.cleanFalsePositives'), difference(paired.cleanFalsePositives)],
      [t('addedTime'), addedTime(paired.addedMs.review)],
      [t('behavior.timeWithPreparation'), addedTime(paired.addedMs.withPreparation)],
      [t('behavior.inputTokens'), extraTokens(paired.addedTokens.input)],
      [t('behavior.outputTokens'), extraTokens(paired.addedTokens.output)],
      [t('addedCost'), addedCost(paired.addedCost)]
    ]),
    el('p', { class: 'muted' }, t('behavior.preparationNote'))
  )
}

function claimsSection({ arms }, { t }) {
  const row = (name, show) => [name, ...arms.map(show)]
  const change = (kind) => (arm) => `${arm.changes[kind]}/${arm.changes.of}`
  return el(
    'section',
    { 'aria-label': t('behavior.claims') },
    el('h3', {}, t('behavior.claims')),
    el('p', { class: 'muted' }, t('behavior.claimsNote')),
    table(
      t('behavior.claimsAndChanges'),
      [t('measure'), ...arms.map(({ name }) => name)],
      [
        row(t('behavior.claim.supported'), ({ claims }) => String(claims.supported)),
        row(t('behavior.claim.inferred'), ({ claims }) => String(claims.inferred)),
        row(t('behavior.claim.wrong'), ({ claims }) => String(claims.wrong)),
        row(t('behavior.change.covered'), change('covered')),
        row(t('behavior.change.misstated'), change('misstated')),
        row(t('behavior.change.omitted'), change('omitted'))
      ],
      null,
      true
    )
  )
}

function categoriesSection({ arms, categories }, context) {
  const { t } = context
  const { share } = detectorValues(context)
  const nameOf = (armId) => arms.find((arm) => arm.armId === armId)?.name ?? armId
  const category = (row) => t(`behavior.category.${row.category}`)
  return el(
    'section',
    { 'aria-label': t('behavior.byCategory') },
    el('h3', {}, t('behavior.byCategory')),
    table(
      t('behavior.eachByCategory'),
      [
        'behavior.category',
        'cases',
        'reviewer',
        'metric.recall',
        'metric.precision',
        'metric.cleanFalsePositives',
        'metric.reviewsDone'
      ].map((key) => t(key)),
      categories.flatMap((row) =>
        row.arms.map((arm) => [
          category(row),
          String(row.cases),
          nameOf(arm.armId),
          share(arm.recall),
          share(arm.precision),
          share(arm.cleanFalsePositives),
          endings(context, arm)
        ])
      ),
      t('behavior.eachByCategory'),
      true
    ),
    table(
      t('behavior.pairedByCategory'),
      ['behavior.category', 'comparedRounds', 'document.defects', 'metric.falseAlarms'].map((key) =>
        t(key)
      ),
      categories.map((row) => [
        category(row),
        `${row.pairs.count}/${row.pairs.of}`,
        t('behavior.gainedLost', { gained: row.gainedDefects, lost: row.lostDefects }),
        t('behavior.addedAvoided', {
          added: row.addedFalseAlarms,
          avoided: row.avoidedFalseAlarms
        })
      ]),
      t('behavior.pairedByCategory'),
      true
    )
  )
}

function coverageSection({ records, defects, erasedCases }, context, earlierComparisons) {
  const { t } = context
  const { number, preparation } = figures(context)
  return el(
    'section',
    { 'aria-label': t('behavior.coverage') },
    el('h3', {}, t('behavior.coverage')),
    facts([
      [t('behavior.casesWithRecord'), `${records.cases.count}/${records.cases.of}`],
      [t('behavior.changesStated'), `${records.coverage.count}/${records.coverage.of}`],
      [
        t('behavior.addedToInstructions'),
        t('behavior.charactersLargest', {
          total: number(records.characters.total),
          largest: number(records.characters.largest)
        })
      ],
      [t('behavior.preparation'), preparation(records.preparation)],
      [
        t('behavior.confirmations'),
        t('behavior.confirmedAs', {
          reproduced: defects.reproduced,
          fixed: defects['later-fix'],
          unknown: defects.unknown
        })
      ],
      erasedCases > 0 && [t('behavior.category.withdrawn'), String(erasedCases)],
      [t('behavior.earlierComparisons'), String(earlierComparisons)]
    ]),
    el('p', { class: 'muted' }, t('behavior.coverageNote'))
  )
}

function criteriaSection({ promotion }, context, earlierComparisons) {
  const { t } = context
  const rules = criteria(context)
  const { outcome, reasons } = promotion
  const why = reasons.map((reason) => t(`behavior.reason.${reason}`, { count: earlierComparisons }))
  return el(
    'section',
    { 'aria-label': t('behavior.criteria') },
    el('h3', {}, t('behavior.criteria')),
    el(
      'p',
      {},
      el('strong', {}, t(`behavior.outcome.${outcome}`)),
      ` ${[...why, t(`behavior.after.${outcome}`)].join(' ')}`
    ),
    table(
      t('behavior.eachCriterion'),
      ['behavior.criterion', 'behavior.limit', 'behavior.measured', 'outcome'].map((key) => t(key)),
      promotion.criteria.map(({ id, limit, value, result }) => [
        rules[id].name,
        rules[id].limit(limit),
        value === null ? t('behavior.notMeasured') : rules[id].value(value),
        t(`behavior.result.${result}`)
      ]),
      null,
      true
    )
  )
}

/** Everything that only a comparison with behaviour records reports. */
export function behaviorResults({ behavior, earlierComparisons }, context) {
  return behavior === null
    ? el('p', {}, context.t('behavior.untilDecided'))
    : [sideBySide, claimsSection, categoriesSection, coverageSection, criteriaSection].map(
        (section) => section(behavior, context, earlierComparisons)
      )
}
