import { button, fileButton } from './datasets-view.js'
import { el, facts, table } from './element.js'
import { outcomeValues } from './outcome-report-view.js'

const STATES = ['verified', 'failed', 'unknown']

const heading = (text) => el('h2', { tabindex: -1, 'data-focus': 'heading' }, text)
const note = (text) => el('p', { class: 'muted' }, text)
const escapedCount = ({ found, known }, t) =>
  known === 0 ? t('unknown') : t('outcomes.of', { count: found, total: known })

function measures(report, { t, values }) {
  const { states, firstPass, escaped, perVerified, cost, time, people, attempts } = report
  const of = (count) => t('outcomes.of', { count, total: report.tasks })
  const card = (name, value, ...notes) =>
    el(
      'div',
      {},
      el('dt', {}, name),
      el('dd', { class: 'value' }, value),
      notes.filter(Boolean).map((text) => el('dd', { class: 'muted' }, text))
    )
  return el(
    'dl',
    { class: 'measures' },
    card(t('work.verified'), of(states.verified), t('work.stateCounts', states)),
    card(t('work.firstPass'), of(firstPass.passed), t('work.firstPassCounts', firstPass)),
    card(
      t('work.escaped'),
      escapedCount(escaped, t),
      escaped.unknown > 0 && t('work.notKnownFor', { count: escaped.unknown }),
      t('work.escapedNote')
    ),
    card(
      t('work.costPerVerified'),
      outcomeValues({ t, values }).perSuccess(perVerified),
      t('work.totalCost', { cost: values.totalWithQuality(cost) }),
      cost.unpriced > 0 && t('outcomes.missingCharges', { count: cost.unpriced })
    ),
    card(
      t('work.time'),
      values.duration(time.medianMs),
      t('work.timed', { count: time.measured, total: time.verified })
    ),
    card(
      t('work.interventions'),
      people.counted === 0
        ? t('unknown')
        : t('outcomes.of', { count: people.attended, total: people.counted }),
      people.missing > 0 && t('work.notKnownFor', { count: people.missing }),
      t('work.corrected', { count: report.corrected })
    ),
    card(
      t('outcomes.humanMinutes'),
      people.minutes === null
        ? t('outcomes.notRecorded')
        : t('work.minutesRecorded', {
            minutes: people.minutes,
            count: people.withMinutes,
            total: report.tasks
          })
    ),
    card(
      t('work.attempts'),
      String(attempts.total),
      t('work.attemptCounts', attempts),
      t('work.totalCost', { cost: values.totalWithQuality(attempts.cost) })
    )
  )
}

function sourceSection(data, { t, values, view, act, importFile, askToForget }) {
  const { source, canManage } = data
  const checked =
    source.completedAt === null
      ? t('work.neverRead')
      : t('work.lastRead', { time: values.time(source.completedAt) })
  const forgetting = [
    el('span', {}, t('work.forgetQuestion')),
    button(
      'forget',
      t('work.forgetConfirm'),
      () => act({ action: 'forget', source: 'all' }),
      'destructive'
    ),
    button('keep', t('cancel'), () => askToForget(false))
  ]
  const controls = [
    source.following
      ? button('follow', t('work.stop'), () => act({ action: 'follow', on: false }, 'follow'))
      : button('follow', t('work.follow'), () => act({ action: 'follow', on: true }, 'follow')),
    source.following
      ? button('check', t('work.check'), () => act({ action: 'check' }, 'check'))
      : null,
    fileButton('import', t('work.import'), importFile),
    button('forget', t('work.forget'), () => askToForget(true), 'destructive')
  ]
  return el(
    'section',
    { 'aria-label': t('work.source') },
    el('h3', {}, t('work.source')),
    note(t(source.following ? 'work.followingNote' : 'work.offNote')),
    source.following && !data.isObserving ? note(t('work.paused')) : null,
    note(checked),
    source.state === 'failed' || source.state === 'unavailable'
      ? note(t(`work.source.${source.state}`))
      : null,
    source.withheld > 0 ? note(t('work.withheld', { count: source.withheld })) : null,
    source.unreadable > 0 ? note(t('work.unreadable', { count: source.unreadable })) : null,
    source.removed > 0 ? note(t('work.removed', { count: source.removed })) : null,
    data.traces.length > 0
      ? facts(
          data.traces.map(({ state, attempts }) => [t(`work.trace.${state}`), String(attempts)])
        )
      : null,
    canManage
      ? el('div', { class: 'actions' }, view.isForgetting ? forgetting : controls)
      : note(t('work.onDesktop'))
  )
}

function associationSection({ associations }, { t }) {
  const row = (name, group) => [
    name,
    ...['tasks', ...STATES].map((column) => String(group[column])),
    escapedCount(group.escaped, t)
  ]
  const title = t('work.associations')
  const headings = (first) => [
    first,
    t('work.tasks'),
    ...STATES.map((state) => t(`work.state.${state}`)),
    t('work.escaped')
  ]
  const setup = (found) =>
    found
      ? [`${found.harness} ${found.version ?? ''}`.trim(), ...found.modules].join(' · ')
      : t('outcomes.notRecorded')
  const usedCorrection = (corrected) =>
    corrected === null ? t('outcomes.notRecorded') : t(corrected ? 'outcomes.yes' : 'outcomes.no')
  return el(
    'section',
    { 'aria-label': title },
    el('h3', {}, title),
    note(t('work.associationsNote')),
    table(
      t('work.setup'),
      headings(t('work.setup')),
      associations.configurations.map((group) => row(setup(group.configuration), group))
    ),
    associations.configurations.length < associations.configurationCount
      ? note(
          t('outcomes.groupsShown', {
            shown: associations.configurations.length,
            count: associations.configurationCount
          })
        )
      : null,
    table(
      t('work.hadCorrection'),
      headings(t('work.hadCorrection')),
      associations.corrections.map((group) => row(usedCorrection(group.corrected), group))
    )
  )
}

const taskName = (task, { t, values }) =>
  task.benchmark
    ? `${task.benchmark.id} · ${task.benchmark.repetition}`
    : (task.issues[0] ??
      task.pullRequests[0]?.key ??
      `${t(`work.kind.${task.kinds[0] ?? 'chat'}`)} · ${values.time(task.startedAt)}`)

/** Pipelines has its own words for how a session ended, and may add some. */
const endName = (end, { t, has }) => (has(`work.end.${end}`) ? t(`work.end.${end}`) : end)

const verdict = ({ state, reason }, { t }) =>
  `${t(`work.state.${state}`)}: ${t(`work.reason.${reason}`)}`

function taskSection(data, context) {
  const { t, values, view, filter, turnPage, open } = context
  const select = el(
    'select',
    {
      id: 'work-state',
      'data-focus': 'state',
      onchange: ({ target }) => filter({ state: target.value })
    },
    ['', ...STATES].map((state) =>
      el('option', { value: state }, state ? t(`work.state.${state}`) : t('work.allStates'))
    )
  )
  select.value = view.state
  const hasMore = data.offset + data.tasks.length < data.matching
  return el(
    'section',
    { 'aria-label': t('work.tasks') },
    el('h3', {}, t('work.tasks')),
    el(
      'div',
      { class: 'fields' },
      el('div', {}, el('label', { for: 'work-state' }, t('work.result')), select)
    ),
    data.tasks.length === 0
      ? note(t('work.none'))
      : table(
          t('work.tasks'),
          [
            t('work.task'),
            t('work.result'),
            t('work.delivery'),
            t('work.firstPass'),
            t('work.attempts'),
            t('cost')
          ],
          data.tasks.map((task) => [
            button(`work:${task.id}`, taskName(task, context), () => open(task.id), 'link'),
            verdict(task, context),
            t(`work.delivery.${task.delivery}`),
            task.firstPass === null ? t('unknown') : t(task.firstPass ? 'yes' : 'no'),
            String(task.attempts),
            values.totalWithQuality(task.cost)
          ])
        ),
    data.offset > 0 || hasMore
      ? el(
          'div',
          { class: 'actions' },
          data.offset > 0 ? button('previous', t('previous'), () => turnPage(-1)) : null,
          hasMore ? button('next', t('next'), () => turnPage(1)) : null
        )
      : null
  )
}

export function workResults(data, context) {
  const { t } = context
  return [
    heading(t('work.tab')),
    note(t('work.intro')),
    measures(data.work, context),
    data.tracksDelivery ? null : note(t('work.deliveryOff')),
    data.apart.chats + data.apart.runs > 0 ? note(t('work.apart', data.apart)) : null,
    ...data.benchmarks.map((group) =>
      el(
        'section',
        { 'aria-label': `${t('work.benchmark')} ${group.arm}` },
        el('h3', {}, `${t('work.benchmark')}: ${group.set} · ${group.arm}`),
        note(t('work.benchmarkNote')),
        measures(group, context)
      )
    ),
    taskSection(data, context),
    associationSection(data, context),
    sourceSection(data, context)
  ].filter(Boolean)
}

export function workTaskResults(task, context) {
  const { t, values, back } = context
  return [
    el('div', { class: 'actions' }, button('back', t('work.all'), back)),
    heading(taskName(task, context)),
    facts([
      [t('work.result'), verdict(task, context)],
      [t('work.delivery'), t(`work.delivery.${task.delivery}`)],
      [
        t('work.firstPass'),
        task.firstPass === null ? t('unknown') : t(task.firstPass ? 'yes' : 'no')
      ],
      task.escaped.length > 0 && [
        t('work.escaped'),
        task.escaped.map((fact) => t(`outcomes.fact.${fact}`)).join(' · ')
      ],
      [t('cost'), values.totalWithQuality(task.cost)],
      task.cost.unpriced > 0 && [t('work.withoutPrice'), String(task.cost.unpriced)],
      [t('work.time'), values.duration(task.elapsedMs)],
      [t('work.interventions'), String(task.interventions ?? t('unknown'))],
      [t('work.corrections'), String(task.corrections ?? t('unknown'))],
      [t('outcomes.humanMinutes'), String(task.minutes ?? t('outcomes.notRecorded'))],
      task.issues.length > 0 && [t('outcomes.issues'), task.issues.join(' · ')],
      task.pullRequests.length > 0 && [
        t('outcomes.pullRequests'),
        task.pullRequests.map(({ key }) => key).join(' · ')
      ]
    ]),
    el(
      'section',
      { 'aria-label': t('work.attempts') },
      el('h3', {}, t('work.attempts')),
      table(
        t('work.attempts'),
        [t('started'), t('work.end'), t('work.result'), t('work.trace'), t('cost')],
        task.steps.map((step) => [
          values.time(step.startedAt),
          step.end === null ? t('unknown') : endName(step.end, context),
          step.verdict ? verdict(step.verdict, context) : t('work.replacedByLater'),
          step.trace === null ? t('outcomes.notRecorded') : t(`work.trace.${step.trace}`),
          values.totalWithQuality(step.cost)
        ])
      ),
      task.steps.length < task.attempts
        ? note(t('outcomes.groupsShown', { shown: task.steps.length, count: task.attempts }))
        : null
    )
  ]
}
