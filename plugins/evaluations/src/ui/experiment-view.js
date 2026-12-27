import { button, fileButton } from './datasets-view.js'
import { el, facts, table } from './element.js'

export const identifier = (value) => el('span', { class: 'identifier' }, value)
export const prose = (value) => el('span', { class: 'prose' }, value)
export const muted = (value) => el('p', { class: 'muted' }, value)
export const heading = (name) => el('h1', { tabindex: -1, 'data-focus': 'heading' }, name)

const stateText = ({ t }, { state, attempts, done, tested }) =>
  state === 'attempts' && done < attempts
    ? t('experiments.waiting', { count: attempts - done })
    : state === 'testing' && tested < done
      ? t('experiments.testing', { done: tested, total: done })
      : t(`experiments.state.${state}`)

export function experimentList({ experiments, folders, paybackRanking }, reasons, context) {
  const { t, values, addPlan, addSample, open, links, setAssumptions } = context
  return [
    el(
      'section',
      {},
      el('h2', {}, t('experiments.tab')),
      muted(t('experiments.note')),
      el(
        'div',
        { class: 'actions' },
        fileButton('add-experiment', t('experiments.new'), addPlan),
        button('add-experiment-sample', t('experiments.sample'), addSample),
        links
      ),
      reasons.length > 0
        ? [
            el('p', { role: 'alert' }, t('experiments.fileRefused')),
            reasonList('experiments.fileRefused', reasons, context)
          ]
        : null,
      folders > 0
        ? el(
            'p',
            {},
            `${t('experiments.openCount', { count: folders })} ${t('experiments.foldersBlock')}`
          )
        : null,
      experiments.length === 0
        ? muted(t('experiments.empty'))
        : table(
            t('experiments.tab'),
            ['experiments.name', 'status', 'experiments.attempts', 'time'].map((key) => t(key)),
            experiments.map((item) => [
              button(
                `experiment:${item.experimentId}`,
                item.name,
                () => open(item.experimentId),
                'link'
              ),
              [
                item.isSample ? t('experiments.simulated') : stateText(context, item),
                item.folders > 0 ? `${t('experiments.count.folders')}: ${item.folders}` : null
              ]
                .filter(Boolean)
                .join(' · '),
              item.attempts === null ? '–' : `${item.done}/${item.attempts}`,
              values.time(item.createdAt)
            ])
          )
    ),
    paybackRanking?.length
      ? paybackRankingSection(paybackRanking, experiments, context, open, setAssumptions)
      : null
  ]
}

/** Realized delivery savings, apart from the conservative projection it sits beside. */
function realizedLine(entry, context) {
  return entry.isEligible && entry.realizedUnitSavingsMicros !== null && entry.delivery
    ? el(
        'p',
        {},
        context.t('experiments.payback.realized', {
          amount: amountText(
            context,
            `${String(entry.currency ?? 'USD').toLowerCase()}-micros`,
            entry.realizedUnitSavingsMicros
          ),
          windowDays: String(entry.delivery.windowDays ?? '?'),
          successes: String(entry.delivery.candidate.successes)
        })
      )
    : null
}
/**
 * The payback ranking over settled experiments. Only eligible entries recommend anything:
 * the rest show their blocking reasons, never a positive projection. Opening an entry leads
 * to the comparison behind it. The volume and horizon are assumptions a reader can edit;
 * changing them authorizes nothing and changes no selection.
 */
function paybackRankingSection(ranking, experiments, context, open, setAssumptions) {
  const { t } = context
  const nameOf = (experimentId) =>
    experiments.find((item) => item.experimentId === experimentId)?.name ?? experimentId
  const lines = ranking.map((entry) => {
    const candidate = `${nameOf(entry.experimentId)} · ${entry.armId ?? entry.candidateDigest}`
    const head = entry.isEligible
      ? t('experiments.payback.paysBack', {
          candidate,
          completions: String(entry.conservativePaybackCompletions ?? entry.paybackCompletions),
          volume: String(entry.volume),
          net: amountText(
            context,
            `${String(entry.currency ?? 'USD').toLowerCase()}-micros`,
            entry.conservativeProjectedNetMicros ?? entry.projectedNetMicros
          )
        })
      : candidate
    return el(
      'div',
      {},
      el('p', {}, head),
      realizedLine(entry, context),
      entry.reasons.length > 0
        ? reasonList('experiments.payback.rankingTitle', entry.reasons, context)
        : null,
      button(
        `payback:${entry.experimentId}`,
        t('experiments.payback.open'),
        () => open(entry.experimentId),
        'link'
      )
    )
  })
  const volume = textField('payback-volume', t('experiments.payback.volume'), {
    value: String(ranking[0].volume),
    inputmode: 'numeric'
  })
  const horizon = textField('payback-horizon', t('experiments.payback.horizon'), {
    value: String(ranking[0].horizonMonths),
    inputmode: 'numeric'
  })
  const whole = (field) => {
    const value = Number(field.querySelector('input').value.trim())
    return Number.isInteger(value) && value > 0 ? value : null
  }
  return el(
    'section',
    { 'aria-label': t('experiments.payback.rankingTitle') },
    el('h2', {}, t('experiments.payback.rankingTitle')),
    muted(
      t('experiments.payback.volumeNote', {
        volume: String(ranking[0].volume),
        horizon: String(ranking[0].horizonMonths)
      })
    ),
    volume,
    horizon,
    el(
      'div',
      { class: 'actions' },
      button('payback-apply', t('experiments.payback.apply'), () => {
        const assumedVolume = whole(volume)
        const assumedHorizon = whole(horizon)
        if (assumedVolume === null || assumedHorizon === null || !setAssumptions) {
          context.say?.(t('experiments.payback.assumptionsWrong'))
          return
        }
        setAssumptions({ volume: assumedVolume, horizonMonths: assumedHorizon })
      })
    ),
    lines
  )
}

/** What someone who may not see plans, tasks or folders gets, such as a paired phone. */
export function experimentCounts({ counts }, { t, links }) {
  return [
    el(
      'section',
      { 'aria-label': t('experiments.tab') },
      el('h2', {}, t('experiments.tab')),
      facts(
        ['open', 'ended', 'folders'].map((key) => [
          t(`experiments.count.${key}`),
          String(counts[key])
        ])
      ),
      muted(t('experiments.onDesktop')),
      el('div', { class: 'actions' }, links)
    )
  ]
}

/** Some texts hold their subject. The others say only what happened, not to what. */
export function reasonLine({ code, subject }, context) {
  const { t, has, reasonText } = context
  const text = reasonText({ code, subject })
  const isNamed = has(`reason.${code}`) && t(`reason.${code}`, { subject: '' }) !== text
  return !subject || isNamed ? text : `${text} (${subjectText(context, subject)})`
}

export function subjectText(context, subject) {
  const { t, has, plan } = context
  if (has(`experiments.metric.${subject}`)) {
    return t(`experiments.metric.${subject}`)
  }
  return plan?.constraints.includes(subject)
    ? conditionText(context, subject)
    : armName(plan, subject)
}

const armsOf = ({ baseline, candidates }) => [baseline, ...candidates]
const armName = (plan, armId) =>
  (plan && armsOf(plan).find(({ id }) => id === armId)?.name) ?? armId

export const reasonList = (key, reasons, context) =>
  el(
    'ul',
    { 'aria-label': context.t(key) },
    reasons.map((reason) => el('li', {}, reasonLine(reason, context)))
  )

function approvalSection({ plan, preview }, context) {
  const { t, has, approve, remove } = context
  const discard = button('remove-experiment', t('experiments.remove'), remove, 'destructive')
  const name = { 'aria-label': t('experiments.state.planned') }
  const title = el('h2', {}, t('experiments.state.planned'))
  if (preview.problem) {
    const key = `problem.${preview.problem}`
    return el(
      'section',
      name,
      title,
      el('p', {}, has(key) ? t(key) : t('problem.other', { reason: preview.problem })),
      el('div', { class: 'actions' }, discard)
    )
  }
  const { digest, cases, families, attempts, reasons, advisories } = preview
  const canApprove = reasons.length === 0
  return el(
    'section',
    name,
    title,
    facts([
      [t('cases'), String(cases)],
      [t('experiments.families'), String(families)],
      [t('experiments.attempts'), String(attempts)],
      [t('planDigest'), identifier(digest)]
    ]),
    advisories.length > 0
      ? [
          muted(t('experiments.advisories')),
          reasonList('experiments.advisories', advisories, context)
        ]
      : null,
    canApprove
      ? [
          el('p', {}, t('experiments.approveNote')),
          el(
            'p',
            {},
            t(plan.purpose === 'search' ? 'experiments.searchNote' : 'experiments.shortlistNote')
          )
        ]
      : [
          el('p', {}, t('experiments.refused')),
          reasonList('experiments.refused', reasons, context)
        ],
    el(
      'div',
      { class: 'actions' },
      canApprove ? button('approve', t('experiments.approve'), () => approve(digest)) : null,
      discard
    )
  )
}

/** `question` is a text, or makes what to ask once the button is pressed. In place, because redrawing the page would lose what is typed elsewhere on it. */
export function confirmed(name, text, question, act, { t }) {
  const root = el('div', { class: 'actions' })
  const start = button(
    name,
    text,
    () => {
      root.replaceChildren(
        ...(typeof question === 'function' ? question() : [el('span', {}, question)]),
        button(`${name}:confirm`, text, act, 'destructive'),
        button(`${name}:keep`, t('experiments.keep'), () => {
          root.replaceChildren(start)
          start.focus()
        })
      )
      root.querySelector('button:last-child')?.focus()
    },
    'destructive'
  )
  root.append(start)
  return root
}

function progressSection({ experiment, foldersElsewhere, spentWithoutResult }, context) {
  const { t, openFolders, showFolders, scoreAvailable, cancel } = context
  const { state, attempts, done, folders, isUnreplayable } = experiment
  const isRunning = state === 'attempts' || state === 'testing'
  const canOpen = state === 'attempts' && !isUnreplayable && done + folders < attempts
  return el(
    'section',
    { 'aria-label': t('progress') },
    el('h2', {}, stateText(context, experiment)),
    el('p', {}, t('experiments.progress', { done, total: attempts })),
    isRunning && isUnreplayable ? el('p', {}, t('problem.experiment_unreplayable')) : null,
    folders > 0
      ? el(
          'p',
          {},
          `${t('experiments.openCount', { count: folders })} ${t('experiments.foldersBlock')}`
        )
      : null,
    spentWithoutResult === 0
      ? null
      : el(
          'p',
          {},
          spentWithoutResult === null
            ? t('experiments.lostUnknown')
            : t('experiments.lost', { cost: amountText(context, 'usd-micros', spentWithoutResult) })
        ),
    isRunning && foldersElsewhere > 0
      ? el('p', {}, t('experiments.elsewhere', { count: foldersElsewhere }))
      : null,
    state === 'attempts' && done > 0 && done < attempts ? muted(t('experiments.scoreNote')) : null,
    el(
      'div',
      { class: 'actions' },
      folders > 0 ? button('folders', t('experiments.showFolders'), showFolders) : null,
      canOpen ? button('open-folders', t('experiments.openFolders'), openFolders) : null,
      state === 'attempts' && done > 0 && done < attempts
        ? button('score-available', t('experiments.scoreAvailable'), scoreAvailable)
        : null
    ),
    isRunning
      ? confirmed(
          'cancel-experiment',
          t('experiments.cancel'),
          t('experiments.cancelQuestion'),
          cancel,
          context
        )
      : null
  )
}

export function amountText({ t, language, values }, unit, value) {
  if (value === null) {
    return t('unavailable')
  }
  if (unit.endsWith('-micros')) {
    return values.total({
      totals: [{ currency: unit.slice(0, -7).toUpperCase(), micros: value }]
    })
  }
  if (unit === 'ms') {
    return values.duration(value)
  }
  const number = (options) =>
    new Intl.NumberFormat(language, { maximumFractionDigits: 1, ...options }).format(value)
  return unit === 'share' ? number({ style: 'percent' }) : `${number({})} ${unit}`
}

export function measured(context, unit, { value, uncertainty }) {
  const { t } = context
  const text = amountText(context, unit, value)
  if (value === null || !uncertainty) {
    return text
  }
  const { low, high } = uncertainty
  return low === null && high === null
    ? `${text} (${t('experiments.rangeUnknown')})`
    : `${text} (${low === null ? '?' : amountText(context, unit, low)} – ${high === null ? '?' : amountText(context, unit, high)})`
}

export const withdrawnText = ({ t }, withdrawal) =>
  t('tradeoffs.withdrawn', { reason: t(`tradeoffs.${withdrawal}`) })

const REJECTIONS = new Map([
  ['constraint_failed', 'experiments.breaks'],
  ['limit_failed', 'experiments.breaks'],
  ['no_improvement', 'experiments.noBetter']
])

/** The worker puts what decided first. The reasons after it only add to that. */
function verdictText({ t }, { outcome, reasons: [deciding] }) {
  if (outcome !== 'rejected') {
    return t(outcome === 'eligible' ? 'experiments.better' : 'experiments.notEnough')
  }
  return t(REJECTIONS.get(deciding?.code) ?? 'experiments.worse')
}

function candidateSection(candidate, context) {
  const { t, plan } = context
  const { armId, reasons, coverage, metrics, leftOut, unmet, withdrawal } = candidate
  const name = armName(plan, armId)
  return el(
    'section',
    { 'aria-label': name },
    el('h3', {}, name),
    el('p', {}, el('strong', {}, verdictText(context, candidate))),
    withdrawal ? el('p', {}, withdrawnText(context, withdrawal)) : null,
    reasonList('experiments.reasons', reasons, context),
    facts([
      [t('experiments.families'), String(coverage.units)],
      [t('experiments.pairs'), `${coverage.completePairs}/${coverage.plannedPairs}`],
      ...unmet.map(({ id, status }) => [
        conditionText(context, id),
        t(`experiments.condition.${status}`)
      ])
    ]),
    table(
      t('experiments.measures', { name }),
      [t('measure'), t('experiments.baseline'), name],
      metrics.map(({ id, unit, baseline, candidate: own }) => [
        t(`experiments.metric.${id}`),
        measured(context, unit, baseline),
        measured(context, unit, own)
      ])
    ),
    leftOut.length > 0
      ? [
          el('p', {}, t('experiments.leftOut')),
          el(
            'ul',
            { 'aria-label': t('experiments.leftOut') },
            leftOut.map(({ code, count }) =>
              el('li', {}, `${count}: ${context.reasonText({ code, subject: null })}`)
            )
          )
        ]
      : null
  )
}

/** Another kind of plan may have conditions of its own, which go by their ID. */
export function conditionText({ t }, id) {
  if (id === 'clean-controls-pass') {
    return t('experiments.cleanControls')
  }
  return id.startsWith('check:') ? t('experiments.check', { name: id.slice('check:'.length) }) : id
}

function resultsSection({ experiment, results }, context) {
  const { t, plan, openTradeoffs } = context
  const { unscored, candidates, arms, repairs, frontierId } = results
  return el(
    'section',
    { 'aria-label': t('results') },
    el('h2', {}, t('results')),
    experiment.isSample ? null : muted(t('experiments.recordedNote')),
    muted(t('experiments.rangeNote', { percent: Math.round(plan.confidence * 100) })),
    unscored > 0 ? el('p', {}, t('experiments.unscored', { count: unscored })) : null,
    candidates.map((candidate) => candidateSection(candidate, context)),
    frontierId
      ? el(
          'div',
          { class: 'actions' },
          button('tradeoffs', t('tradeoffs'), () => openTradeoffs(frontierId))
        )
      : null,
    table(
      t('experiments.attempts'),
      [
        'experiments.setup',
        'experiments.planned',
        'experiments.scored',
        'experiments.overLimit',
        'experiments.notScored',
        'experiments.missing'
      ].map((key) => t(key)),
      arms.map((arm) => [
        armName(plan, arm.armId),
        ...['planned', 'scored', 'overLimit', 'unscored', 'missing'].map((key) => String(arm[key]))
      ]),
      t('experiments.attempts')
    ),
    repairs.length > 0
      ? [
          table(
            t('experiments.repairs'),
            [
              'experiments.setup',
              'experiments.reported',
              'experiments.failedChecks',
              'experiments.resets',
              'experiments.solvedAlone'
            ].map((key) => t(key)),
            repairs.map((row) => [
              armName(plan, row.armId),
              ...['reported', 'failedChecks', 'resets', 'solvedAlone'].map((key) =>
                String(row[key])
              )
            ]),
            t('experiments.repairs')
          ),
          muted(t('experiments.repairsNote'))
        ]
      : null
  )
}

function planSection({ approval }, context) {
  const { t, values, plan } = context
  return el(
    'section',
    { 'aria-label': t('plan') },
    el('h2', {}, t('plan')),
    facts([
      [t('experiments.question'), plan.intendedChange],
      [t('partition'), t(`partition.${plan.purpose === 'search' ? 'development' : 'validation'}`)],
      [t('taskClass'), t(`task.${plan.taskClass}`)],
      [t('risk'), t(`level.${plan.risk}`)],
      [t('repeats'), String(plan.repetitions)],
      [
        t('experiments.minimum'),
        t('experiments.minimumText', {
          count: plan.minimumEvidence.units,
          percent: Math.round(plan.minimumEvidence.maximumOmittedShare * 100)
        })
      ],
      [
        t('experiments.limits'),
        `${amountText(context, 'usd-micros', plan.limits.costMicros)} · ${values.duration(plan.trialTimeoutMs)}`
      ],
      [
        t('experiments.measuresUsed'),
        plan.metrics
          .map(
            ({ id, role }) => `${t(`experiments.metric.${id}`)} (${t(`experiments.role.${role}`)})`
          )
          .join(', ')
      ],
      [
        t('experiments.conditions'),
        plan.constraints.map((id) => conditionText(context, id)).join(', ')
      ],
      [t('experiments.environment'), plan.environment],
      [t('experiments.providers'), plan.providers],
      [t('experiments.shared'), prose(plan.sharedSettings)],
      [t('experiments.author'), values.person(plan.author.id)],
      approval && [t('approved'), `${values.person(approval.by)} · ${values.time(approval.at)}`]
    ]),
    table(
      t('experiments.setups'),
      [t('experiments.setup'), t('experiments.howTo')],
      armsOf(plan).map(({ name, setup }, index) => [
        index === 0 ? `${name} (${t('experiments.baseline')})` : name,
        prose(setup)
      ])
    )
  )
}

const textField = (id, text, attributes = {}) =>
  el(
    'div',
    {},
    el('label', { for: id }, text),
    el('input', { id, type: 'text', autocomplete: 'off', 'data-focus': id, ...attributes })
  )

/**
 * Owner controls for agent-run trials. Binding is desktop-only work behind `experiments.act`;
 * the refusals say what the host could not prove. Nothing here starts anything on its own:
 * approval binds, and trials dispatch only through the measured lane's own checks.
 */
function measuredSection(data, context) {
  const { t, values, approveMeasured, disableMeasured, refusal } = context
  const { measured, approval, experiment } = data
  if (!measured) {
    return null
  }
  const title = el('h2', {}, t('experiments.measured.title'))
  const reasons = refusal?.length
    ? reasonList('experiments.measured.title', refusal, context)
    : null
  if (measured.state === 'measured') {
    return el(
      'section',
      { 'aria-label': t('experiments.measured.title') },
      title,
      el(
        'p',
        {},
        measured.phase === 'disabling'
          ? t('experiments.measured.disabling')
          : t('experiments.measured.enabled')
      ),
      facts([
        [t('experiments.measured.agent'), measured.agent],
        [t('experiments.measured.model'), measured.model ?? t('unavailable')],
        [t('experiments.measured.effort'), measured.effort ?? t('unavailable')],
        [t('experiments.measured.cap'), amountText(context, 'usd-micros', measured.costMicros)],
        [t('experiments.measured.time'), amountText(context, 'ms', measured.activeMs)],
        [t('experiments.measured.expires'), values.time(measured.expiresAt)]
      ]),
      muted(t('experiments.measured.provenance')),
      reasons,
      el(
        'div',
        { class: 'actions' },
        measured.phase === 'enabled'
          ? confirmed(
              'disable-measured',
              t('experiments.measured.disable'),
              t('experiments.measured.disableQuestion'),
              disableMeasured,
              context
            )
          : null
      )
    )
  }
  if (!approval || experiment.isSample || !approveMeasured) {
    return reasons
      ? el('section', { 'aria-label': t('experiments.measured.title') }, title, reasons)
      : null
  }
  const agent = textField('measured-agent', t('experiments.measured.agent'), { value: 'claude' })
  const model = textField('measured-model', t('experiments.measured.model'))
  const effort = textField('measured-effort', t('experiments.measured.effort'))
  const bind = button('approve-measured', t('experiments.measured.approve'), () =>
    approveMeasured({
      agent: agent.querySelector('input').value.trim(),
      model: model.querySelector('input').value.trim() || null,
      effort: effort.querySelector('input').value.trim() || null
    })
  )
  return el(
    'section',
    { 'aria-label': t('experiments.measured.title') },
    title,
    muted(t('experiments.measured.note')),
    agent,
    model,
    effort,
    reasons,
    el('div', { class: 'actions' }, bind)
  )
}

/** What a settled candidate would take to earn back. A projection, never a go-ahead. */
function paybackSection(data, context) {
  const { t, plan } = context
  const payback = data.payback ?? []
  if (payback.length === 0) {
    return null
  }
  const lines = payback.map((entry) => {
    const candidate = armName(plan, entry.armId ?? entry.candidateDigest)
    // Only an eligible entry may recommend anything. Blocked entries show their reasons and
    // no projection at all, however the raw savings arithmetic looks.
    const head = entry.isEligible
      ? t('experiments.payback.paysBack', {
          candidate,
          completions: String(entry.conservativePaybackCompletions ?? entry.paybackCompletions),
          volume: String(entry.volume),
          net: amountText(
            context,
            `${String(entry.currency ?? 'USD').toLowerCase()}-micros`,
            entry.conservativeProjectedNetMicros ?? entry.projectedNetMicros
          )
        })
      : candidate
    const range =
      entry.isEligible &&
      entry.unitSavingsLowMicros !== null &&
      entry.unitSavingsHighMicros !== null &&
      entry.unitSavingsLowMicros !== entry.unitSavingsHighMicros
        ? el(
            'p',
            {},
            t('experiments.payback.range', {
              low: amountText(context, 'usd-micros', entry.unitSavingsLowMicros),
              high: amountText(context, 'usd-micros', entry.unitSavingsHighMicros)
            })
          )
        : null
    return el(
      'div',
      {},
      el('p', {}, head),
      range,
      realizedLine(entry, context),
      entry.reasons.length > 0
        ? reasonList('experiments.payback.title', entry.reasons, context)
        : null
    )
  })
  return el(
    'section',
    { 'aria-label': t('experiments.payback.title') },
    el('h2', {}, t('experiments.payback.title')),
    muted(
      t('experiments.payback.volumeNote', {
        volume: String(payback[0].volume),
        horizon: String(payback[0].horizonMonths)
      })
    ),
    lines
  )
}

export function experimentPage(data, shared) {
  const { experiment, plan, results } = data
  const context = { ...shared, plan }
  const { t, back } = context
  return [
    el('div', { class: 'actions' }, button('back', t('experiments.back'), back)),
    heading(plan.name),
    experiment.isSample ? el('p', {}, el('strong', {}, t('experiments.simulated'))) : null,
    experiment.state === 'planned'
      ? approvalSection(data, context)
      : experiment.isSample
        ? null
        : progressSection(data, context),
    results ? resultsSection(data, context) : null,
    measuredSection(data, context),
    paybackSection(data, context),
    planSection(data, context)
  ].filter(Boolean)
}
