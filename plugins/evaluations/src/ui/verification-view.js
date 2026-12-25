import { button } from './datasets-view.js'
import { detectorValues } from './detector-values.js'
import { el, facts, table } from './element.js'
import { areValid, choice, field, textOf } from './outcome-fields.js'
import { outcomeValues } from './outcome-report-view.js'

const TASKS = ['review', 'bug-fix', 'feature', 'refactor', 'other']
const LEVELS = ['low', 'medium', 'high']
const STATES = ['unresolved', 'defect', 'false-alarm', 'disputed', 'flaky']
const PARTS = ['verification', 'repair', 'building', 'other', 'run']
const FOUND_BY = ['review', 'check', 'pull-request', 'delivery']

function filterFields({ revisions }, { t, values, filter, setFilter }) {
  const day = (value) => el('input', { type: 'date', value })
  const any = (kind, names) => [
    ['', t('all')],
    ...names.map((name) => [name, t(`${kind}.${name}`)])
  ]
  const revision = (item) => `${item.pipelineName} ${values.revision(item)}`
  return [
    el(
      'div',
      { class: 'fields' },
      field('checks-from', t('outcomes.from'), day(filter.from)),
      field('checks-to', t('outcomes.to'), day(filter.to)),
      field(
        'checks-revision',
        t('revision'),
        choice(
          [['', t('all')], ...revisions.map((item) => [item.key, revision(item)])],
          filter.revision
        )
      ),
      field('checks-task', t('taskClass'), choice(any('task', TASKS), filter.task)),
      field('checks-risk', t('risk'), choice(any('level', LEVELS), filter.risk))
    ),
    el(
      'div',
      { class: 'actions' },
      button('checks-filter', t('outcomes.apply'), () => {
        if (areValid('checks-from', 'checks-to')) {
          setFilter({
            from: textOf('checks-from'),
            to: textOf('checks-to'),
            revision: textOf('checks-revision'),
            task: textOf('checks-task'),
            risk: textOf('checks-risk')
          })
        }
      })
    )
  ]
}

function cards({ defects, perCatch, time, repair, spend }, context) {
  const { t, values } = context
  const show = detectorValues(context)
  const card = (name, value, ...notes) =>
    el(
      'div',
      {},
      el('dt', {}, name),
      el('dd', { class: 'value' }, value),
      notes.filter(Boolean).map((note) => el('dd', { class: 'muted' }, note))
    )
  const { objections } = defects
  const undecided = objections.unresolved + objections.disputed
  return el(
    'dl',
    { class: 'measures' },
    card(
      t('checks.distinct'),
      String(defects.distinct),
      t('checks.caughtInTime', {
        count: defects.caught,
        later: defects.distinct - defects.caught
      }),
      undecided > 0 && t('checks.undecidedCount', { count: undecided })
    ),
    card(
      t('checks.detections'),
      String(defects.detections),
      t('checks.sharedAndExclusive', { shared: defects.shared, exclusive: defects.exclusive }),
      t('checks.reportCount', { count: defects.reports })
    ),
    card(
      t('checks.missedEarlier'),
      show.share(defects.missed),
      defects.missesUndecided > 0 && t('checks.missesUndecided', { count: defects.missesUndecided })
    ),
    card(
      t('checks.costPerCatch'),
      show.perCatch(perCatch),
      spend.verification.unpriced > 0 &&
        t('outcomes.missingCharges', { count: spend.verification.unpriced }),
      t('checks.costPerCatchNote')
    ),
    card(t('checks.waiting'), show.time(time.waiting), t('checks.waitingNote')),
    card(
      t('checks.repairTime'),
      values.duration(repair.medianMs),
      t('checks.reverified', { count: repair.verified, total: repair.defects })
    )
  )
}

function objectionFacts({ defects }, { t }) {
  const { objections, firstFound } = defects
  const list = (kind, names, counts) =>
    names.map((name) => `${t(`checks.${kind}.${name}`)}: ${counts[name]}`).join(' · ')
  return facts([
    [t('checks.objections'), `${objections.total} (${list('state', STATES, objections)})`],
    [t('checks.firstFound'), list('found', FOUND_BY, firstFound)]
  ])
}

function spendSection(report, context) {
  const { t, values } = context
  const show = detectorValues(context)
  const { spend, cost, laterCost, time, repair, human, experiments } = report
  return [
    el('h3', {}, t('checks.spend')),
    el('p', { class: 'muted' }, t('checks.spendNote')),
    table(
      t('checks.spend'),
      [t('purpose'), t('cost')],
      [
        ...PARTS.map((part) => [
          t(`checks.part.${part}`),
          spend[part].priced + spend[part].unpriced === 0
            ? t('none')
            : values.totalWithQuality(spend[part])
        ]),
        [el('strong', {}, t('outcomes.deliveryCost')), values.totalWithQuality(cost)]
      ]
    ),
    el('h3', {}, t('checks.timeAndRepair')),
    facts([
      [t('checks.workerTime'), show.time(time.workers)],
      [t('checks.runnerTime'), show.time(time.runners)],
      [t('checks.runnerCost'), t('checks.runnerCostUnknown')],
      [
        t('checks.repairs'),
        t('checks.repairCounts', {
          total: repair.defects,
          verified: repair.verified,
          unchecked: repair.unchecked,
          open: repair.open
        })
      ],
      [
        t('checks.repairCost'),
        repair.cost ? values.totalWithQuality(repair.cost) : t('outcomes.notRecorded')
      ],
      [
        t('checks.correctedIssues'),
        t('checks.correctedCount', {
          share: show.share(repair.succeeded),
          open: repair.issues - repair.succeeded.of
        })
      ]
    ]),
    el('h3', {}, t('outcomes.spendApart')),
    facts([
      [
        t('outcomes.humanMinutes'),
        human.minutes === null ? t('outcomes.notRecorded') : String(human.minutes)
      ],
      [
        t('outcomes.experimentCost'),
        experiments.count === 0 ? t('none') : values.totalWithQuality(experiments.cost)
      ],
      laterCost.priced + laterCost.unpriced > 0 && [
        t('outcomes.laterWork'),
        values.totalWithQuality(laterCost)
      ]
    ])
  ]
}

function visitText({ total, timedOut, noVerdict, unmatched, unknown, notRun, running }, { t }) {
  const other = [
    ['timed-out', timedOut],
    ['no-verdict', noVerdict],
    ['unmatched', unmatched],
    ['unknown', unknown],
    ['not-run', notRun],
    ['running', running]
  ]
  return [
    String(total),
    ...other
      .filter(([, count]) => count > 0)
      .map(([name, count]) => `${t(`checks.outcome.${name}`)}: ${count}`)
  ].join(' · ')
}

function cohortSection(cohort, context) {
  const { t, values } = context
  const show = detectorValues(context)
  const { label } = outcomeValues(context)
  const name = [
    label('task', cohort.taskClass),
    `${t('risk')}: ${label('level', cohort.risk)}`,
    t(`checks.environment.${cohort.environment}`)
  ].join(' · ')
  return el(
    'section',
    { 'aria-label': name },
    el('h3', {}, name),
    el(
      'p',
      { class: 'muted' },
      t('checks.cohortText', {
        issues: cohort.issues,
        defects: cohort.distinct,
        missed: cohort.missed.count,
        each: show.perCatch(cohort.perCatch)
      })
    ),
    table(
      name,
      [
        'detector',
        'looks',
        'caught',
        'onlyThis',
        'withOthers',
        'first',
        'missed',
        'recall',
        'precision',
        'time',
        'cost',
        'costPerCatch'
      ].map((key) => t(`checks.${key}`)),
      cohort.detectors.map((detector) => [
        show.detector(detector),
        visitText(detector.visits, context),
        String(detector.caught),
        String(detector.exclusive),
        String(detector.shared),
        String(detector.first),
        detector.missesUndecided > 0
          ? `${detector.missed} · ${t('checks.missesUndecided', { count: detector.missesUndecided })}`
          : String(detector.missed),
        show.share(detector.recall),
        show.share(detector.precision),
        detector.visits.total === 0 ? '' : show.time(detector.time),
        detector.spend === null
          ? detector.visits.total === 0
            ? ''
            : t('checks.runnerCostUnknown')
          : values.totalWithQuality(detector.spend),
        detector.spend === null ? '' : show.perCatch(detector.perCatch)
      ])
    ),
    cohort.detectors.length < cohort.detectorCount
      ? el(
          'p',
          { class: 'muted' },
          t('outcomes.groupsShown', {
            shown: cohort.detectors.length,
            count: cohort.detectorCount
          })
        )
      : null
  )
}

export function objectionState({ state, dismissed, alsoPassed }, { t }) {
  return [
    t(`checks.state.${state}`),
    state === 'unresolved' && dismissed && t(`checks.dismissed.${dismissed}`),
    state === 'unresolved' && alsoPassed && t('checks.alsoPassed')
  ]
    .filter(Boolean)
    .join(' · ')
}

/** A delivery problem has the same names here as in the outcomes report. */
export const objectionName = ({ kind, name }, { t, has }) =>
  kind === 'delivery' && has(`outcomes.fact.${name}`)
    ? t(`outcomes.fact.${name}`)
    : kind === 'pull-request'
      ? t('checks.kind.pull-request')
      : name

function objectionSection(data, context) {
  const { t, values, filter, setFilter, openObjection } = context
  const show = detectorValues(context)
  const { objections, matching, offset, pageSize } = data
  const last = offset + objections.length
  return el(
    'section',
    { 'aria-label': t('checks.objections') },
    el('h2', {}, t('checks.objections')),
    el('p', { class: 'muted' }, t('checks.objectionsNote')),
    el(
      'div',
      { class: 'fields' },
      field(
        'objection-state',
        t('decision'),
        choice(
          [['', t('all')], ...STATES.map((name) => [name, t(`checks.state.${name}`)])],
          filter.state,
          { onchange: () => setFilter({ state: textOf('objection-state') }) }
        )
      )
    ),
    objections.length === 0
      ? el('p', { class: 'muted' }, t('checks.noObjections'))
      : table(
          t('checks.objections'),
          [
            t('checks.objection'),
            t('decision'),
            t('checks.raisedBy'),
            t('source.issue'),
            t('stage'),
            t('time')
          ],
          objections.map((objection) => [
            button(
              `objection:${objection.key}`,
              objectionName(objection, context),
              () => openObjection(objection.key),
              'link'
            ),
            objectionState(objection, context),
            objection.detector ? show.nameOf(objection.detector) : t('hiddenUntilDecided'),
            objection.issues.map(({ id }) => id).join(', '),
            objection.stageId ?? '',
            objection.firstAt === null ? '' : values.time(objection.firstAt)
          ])
        ),
    matching > pageSize
      ? el(
          'div',
          { class: 'actions' },
          el(
            'span',
            { class: 'muted' },
            t('shownRange', { from: offset + 1, to: last, count: matching })
          ),
          offset > 0
            ? button('previous', t('previous'), () => setFilter({ offset: offset - pageSize }))
            : null,
          last < matching
            ? button('next', t('next'), () => setFilter({ offset: offset + pageSize }))
            : null
        )
      : null
  )
}

export function verificationResults(data, context) {
  const { t, back } = context
  const { report, tracking } = data
  const { coverage, cohorts } = report ?? {}
  return [
    el('div', { class: 'actions' }, button('back', t('outcomes.back'), back)),
    el(
      'section',
      { 'aria-label': t('checks.title') },
      el('h1', { tabindex: -1, 'data-focus': 'heading' }, t('checks.title')),
      el('p', {}, t('checks.intro')),
      tracking.on ? null : el('p', { class: 'muted' }, t('outcomes.pausedNote')),
      filterFields(data, context),
      report && report.issues > 0
        ? [
            el(
              'p',
              { class: 'muted' },
              t('checks.coverage', {
                complete: coverage.complete,
                total: coverage.runs,
                partial: coverage.partial,
                unread: coverage.runs - coverage.complete - coverage.partial
              })
            ),
            cards(report, context),
            objectionFacts(report, context),
            ...spendSection(report, context)
          ]
        : el('p', { class: 'muted' }, t('outcomes.noIssues'))
    ),
    report && report.issues > 0
      ? el(
          'section',
          { 'aria-label': t('checks.compare') },
          el('h2', {}, t('checks.compare')),
          el('p', { class: 'muted' }, t('checks.compareNote')),
          cohorts.groups.map((cohort) => cohortSection(cohort, context)),
          cohorts.groups.length < cohorts.count
            ? el(
                'p',
                { class: 'muted' },
                t('outcomes.groupsShown', { shown: cohorts.groups.length, count: cohorts.count })
              )
            : null
        )
      : null,
    objectionSection(data, context)
  ].filter(Boolean)
}
