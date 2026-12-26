import { button, fileButton } from './datasets-view.js'
import { el, facts, table } from './element.js'
import {
  amountText,
  conditionText,
  confirmed,
  heading,
  identifier,
  measured,
  muted,
  prose,
  reasonLine,
  reasonList,
  subjectText,
  withdrawnText
} from './experiment-view.js'
import { pageButtons } from './reviewer-results-view.js'

const MINIMUM_UNITS = 'search:minimum-units'

const textField = (id, text, attributes = {}) =>
  el(
    'div',
    {},
    el('label', { for: id }, text),
    el('input', { id, type: 'text', autocomplete: 'off', 'data-focus': id, ...attributes })
  )

const UNITS = { 'hidden-tests-passed': 'share', cost: 'usd-micros', time: 'ms' }

function stateText({ t }, { state, check }) {
  if (state === 'attempts' && check.done < check.attempts) {
    return t('experiments.waiting', { count: check.attempts - check.done })
  }
  return state === 'testing' && check && check.tested < check.done
    ? t('experiments.testing', { done: check.tested, total: check.done })
    : t(`searches.state.${state}`)
}

const backButton = ({ t, back }, key) =>
  el('div', { class: 'actions' }, button('back', t(key), back))

const refusedFile = (reasons, context) =>
  reasons.length > 0
    ? [
        el('p', { role: 'alert' }, context.t('searches.fileRefused')),
        reasonList('searches.fileRefused', reasons, context)
      ]
    : null

const openFolderText = ({ t }, folders) =>
  folders > 0
    ? el(
        'p',
        {},
        `${t('experiments.openCount', { count: folders })} ${t('experiments.foldersBlock')}`
      )
    : null

export function searchList({ searches, folders }, reasons, context) {
  const { t, values, create, open } = context
  return [
    backButton(context, 'experiments.back'),
    heading(t('searches')),
    muted(t('searches.note')),
    el('div', { class: 'actions' }, fileButton('add-search', t('searches.new'), create)),
    ...(refusedFile(reasons, context) ?? []),
    openFolderText(context, folders),
    searches.length === 0
      ? muted(t('searches.empty'))
      : table(
          t('searches'),
          ['searches.name', 'status', 'searches.drafts', 'time'].map((key) => t(key)),
          searches.map((item) => [
            button(`search:${item.searchId}`, item.name, () => open(item.searchId), 'link'),
            [
              stateText(context, item),
              item.folders > 0 ? `${t('experiments.count.folders')}: ${item.folders}` : null
            ]
              .filter(Boolean)
              .join(' · '),
            String(item.drafts),
            values.time(item.createdAt)
          ])
        )
  ].filter(Boolean)
}

/** What someone who may not see setups, tasks or folders gets, such as a paired phone. */
export function searchCounts({ counts }, context) {
  const { t } = context
  return [
    backButton(context, 'experiments.back'),
    heading(t('searches')),
    facts(['open', 'ended'].map((key) => [t(`experiments.count.${key}`), String(counts[key])])),
    muted(t('searches.onDesktop'))
  ]
}

/** The baseline is judged before anyone drafts, and the preview assumes that it passes everything. */
function openingReasons(key, reasons, context, isPreview) {
  const { t } = context
  const line = (reason) => {
    const { code, subject } = reason
    if (code !== 'baseline_inconclusive' || !subject) {
      return reasonLine(reason, context)
    }
    const about = subject.slice(subject.indexOf(':') + 1)
    return t(isPreview ? 'searches.tooFewCases' : 'searches.baselineUnclear', {
      subject: about === MINIMUM_UNITS ? t('experiments.minimum') : subjectText(context, about)
    })
  }
  return [
    el('p', {}, t(key)),
    el(
      'ul',
      { 'aria-label': t(key) },
      [...new Set(reasons.map(line))].map((text) => el('li', {}, text))
    )
  ]
}

function startSection({ preview }, context) {
  const { t, has, start, remove } = context
  const discard = button('remove-search', t('searches.remove'), remove, 'destructive')
  const name = { 'aria-label': t('searches.state.planned') }
  const title = el('h2', {}, t('searches.state.planned'))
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
  const { digest, cases, families, attempts, reasons } = preview
  const canStart = reasons.length === 0
  return el(
    'section',
    name,
    title,
    facts([
      [t('cases'), String(cases)],
      [t('experiments.families'), String(families)],
      [t('searches.attemptsPerDraft'), String(attempts)]
    ]),
    canStart
      ? [el('p', {}, t('searches.startNote')), el('p', {}, t('searches.retires'))]
      : openingReasons('searches.refused', reasons, context, true),
    el(
      'div',
      { class: 'actions' },
      canStart ? button('start-search', t('searches.start'), () => start(digest)) : null,
      discard
    )
  )
}

function progressSection({ search, progress, foldersElsewhere }, context) {
  const { t, openFolders, showFolders, scoreAvailable, stop } = context
  const { state, check, folders } = search
  const isRunning = ['draft', 'attempts', 'testing'].includes(state)
  const isMissingSome = state === 'attempts' && check.done < check.attempts
  const stopReason = progress?.stopReason
  return el(
    'section',
    { 'aria-label': t('progress') },
    el('h2', {}, stateText(context, search)),
    stopReason
      ? el('p', {}, t('searches.stopped', { reason: context.reasonText(stopReason) }))
      : null,
    check
      ? [
          el(
            'p',
            {},
            check.isBaseline
              ? t('searches.tryingBaseline', { name: check.name })
              : t('searches.trying', { name: check.name })
          ),
          el('p', {}, t('experiments.progress', { done: check.done, total: check.attempts }))
        ]
      : null,
    openFolderText(context, folders),
    isRunning && foldersElsewhere > 0
      ? el('p', {}, t('experiments.elsewhere', { count: foldersElsewhere }))
      : null,
    isMissingSome && check.done > 0 ? muted(t('experiments.scoreNote')) : null,
    el(
      'div',
      { class: 'actions' },
      folders > 0 ? button('folders', t('experiments.showFolders'), showFolders) : null,
      isMissingSome && check.done + check.folders < check.attempts
        ? button('open-folders', t('experiments.openFolders'), openFolders)
        : null,
      isMissingSome && check.done > 0
        ? button('score-available', t('experiments.scoreAvailable'), scoreAvailable)
        : null
    ),
    isRunning
      ? confirmed('stop-search', t('searches.stop'), t('searches.stopQuestion'), stop, context)
      : null
  )
}

function briefSection({ brief }, refusal, context) {
  const { t, copyBrief, addDraft } = context
  return el(
    'section',
    { 'aria-label': t('searches.brief') },
    el('h2', {}, t('searches.brief')),
    muted(t('searches.briefNote')),
    brief.earlierOutcomes.length > 0
      ? [
          el('p', {}, t('searches.earlier')),
          reasonList('searches.earlier', brief.earlierOutcomes, context)
        ]
      : null,
    el('p', {}, t('searches.draftRetires')),
    refusedFile(refusal, context),
    el(
      'div',
      { class: 'actions' },
      button('copy-brief', t('searches.copyBrief'), copyBrief),
      fileButton('add-draft', t('searches.addDraft'), (file) => addDraft(file, brief.attemptId))
    )
  )
}

const nameOf = ({ t }, { name, number }) => name ?? t('searches.unnamed', { number })

const scoreText = (context, score, metric) =>
  score && Object.hasOwn(score.measurements, metric)
    ? measured(context, UNITS[metric], score.measurements[metric])
    : '–'

function bestSection({ search, file, progress }, context) {
  const { t } = context
  const { best, baseline, sinceProgress, spentMicros, spend } = progress
  const spendText = (kind) => {
    const entry = spend?.byKind.find(({ kind: shown }) => shown === kind)
    // Nothing known at all is unmeasured, never "at least $0". A measured zero still shows.
    if (!entry || (entry.unknownOperations > 0 && entry.knownMicros === 0)) {
      return t('searches.notMeasured')
    }
    const amount = t('atLeast', {
      count: amountText(context, 'usd-micros', entry.knownMicros)
    })
    return entry.unknownOperations > 0
      ? `${amount} · ${t('searches.spendUnknownCount', { count: entry.unknownOperations })}`
      : amount
  }
  return el(
    'section',
    { 'aria-label': t('searches.best') },
    el('h2', {}, t('searches.best')),
    best ? el('p', {}, el('strong', {}, nameOf(context, best))) : el('p', {}, t('searches.noBest')),
    table(
      t('searches.best'),
      [t('measure'), t('experiments.baseline'), ...(best ? [nameOf(context, best)] : [])],
      file.metrics.map(({ id }) => [
        t(`experiments.metric.${id}`),
        scoreText(context, baseline, id),
        ...(best ? [scoreText(context, best.score, id)] : [])
      ])
    ),
    muted(t('experiments.rangeNote', { percent: file.confidence * 100 })),
    sinceProgress > 0 ? el('p', {}, t('searches.noProgress', { count: sinceProgress })) : null,
    facts([
      [t('searches.drafts'), `${search.drafts}/${file.limits.drafts}`],
      [
        t('searches.spent'),
        spentMicros === null
          ? t('unavailable')
          : t('atLeast', { count: amountText(context, 'usd-micros', spentMicros) })
      ],
      [t('searches.drafting'), spendText('draft')],
      [t('searches.spendScoring'), spendText('scoring')]
    ])
  )
}

function resultOf({ t }, { state, standing }) {
  if (standing !== null) {
    return t(`searches.standing.${standing}`)
  }
  return state === 'uncertain' ? t('unknown') : t(`searches.draft.${state}`)
}

function draftsSection({ file, progress }, context) {
  const { t, copySetup } = context
  const { drafts, offset, pageSize, draftCount } = progress
  if (drafts.length === 0) {
    return null
  }
  const listOf = (lines, more) => [
    lines.length > 0
      ? el(
          'ul',
          {},
          lines.map((line) => el('li', {}, line))
        )
      : '–',
    more > 0 ? el('div', { class: 'muted' }, t('searches.more', { count: more })) : null
  ]
  return el(
    'section',
    { 'aria-label': t('searches.drafts') },
    el('h2', {}, t('searches.drafts')),
    table(
      t('searches.drafts'),
      [
        t('searches.draftName'),
        t('searches.result'),
        t('experiments.reasons'),
        t('searches.changes'),
        ...file.metrics.map(({ id }) => t(`experiments.metric.${id}`))
      ],
      drafts.map((draft) => [
        draft.name === null
          ? nameOf(context, draft)
          : el(
              'div',
              {},
              nameOf(context, draft),
              el(
                'div',
                {},
                button(
                  `copy-setup:${draft.attemptId}`,
                  t('searches.copySetup'),
                  () => copySetup(draft.attemptId),
                  'link'
                )
              )
            ),
        resultOf(context, draft),
        el(
          'div',
          {},
          listOf(
            [
              ...(draft.withdrawal ? [withdrawnText(context, draft.withdrawal)] : []),
              ...draft.reasons.map((reason) => reasonLine(reason, context))
            ],
            draft.moreReasons
          )
        ),
        el('div', {}, listOf(draft.changes.map(identifier), draft.moreChanges)),
        ...file.metrics.map(({ id }) => scoreText(context, draft.score, id))
      ])
    ),
    pageButtons('drafts', { offset, pageSize, shown: drafts.length, count: draftCount }, context)
  )
}

function shortlistSection({ progress: { shortlist }, proposalId }, context) {
  const { t, values, freeze, copyShortlist, openChange } = context
  const { digest, names, withdrawals, frozenAt } = shortlist
  return el(
    'section',
    { 'aria-label': t('searches.shortlist') },
    el('h2', {}, t('searches.shortlist')),
    el(
      'ol',
      { 'aria-label': t('searches.shortlist') },
      names.map((name, index) =>
        el(
          'li',
          {},
          withdrawals[index] ? `${name} (${withdrawnText(context, withdrawals[index])})` : name
        )
      )
    ),
    frozenAt === null
      ? [
          el('p', {}, t('searches.freezeNote')),
          el(
            'div',
            { class: 'actions' },
            button('freeze-shortlist', t('searches.freeze'), () => freeze(digest))
          )
        ]
      : [
          el('p', {}, t('searches.frozen', { time: values.time(frozenAt) })),
          muted(t(proposalId ? 'searches.nextStepOfChange' : 'searches.nextStep')),
          el(
            'div',
            { class: 'actions' },
            proposalId
              ? button('open-change', t('searches.openChange'), () => openChange(proposalId))
              : null,
            button('copy-shortlist', t('searches.copyShortlist'), copyShortlist)
          )
        ]
  )
}

/**
 * Owner controls for optimizer drafting. Approval is desktop-only work behind `searches.act`;
 * the refusals say what the host could not prove. Nothing here starts anything on its own.
 */
function optimizerSection({ search, start }, context) {
  const { t, approveOptimizer, disableOptimizer, refusal } = context
  if (!start) {
    return null
  }
  const title = el('h2', {}, t('searches.optimizer.title'))
  const reasons = refusal?.length ? reasonList('searches.optimizer.title', refusal, context) : null
  const { optimizer } = search
  if (optimizer) {
    return el(
      'section',
      { 'aria-label': t('searches.optimizer.title') },
      title,
      el(
        'p',
        {},
        optimizer.state === 'enabled'
          ? t('searches.optimizer.enabled')
          : t('searches.optimizer.disabling')
      ),
      facts([
        [
          t('searches.optimizer.from'),
          optimizer.isApplied ? t('searches.optimizer.applied') : t('searches.optimizer.notApplied')
        ],
        [t('experiments.measured.agent'), optimizer.agent],
        [t('experiments.measured.model'), optimizer.model],
        [t('experiments.measured.cap'), amountText(context, 'usd-micros', optimizer.costMicros)],
        [t('experiments.measured.time'), amountText(context, 'ms', optimizer.activeMs)]
      ]),
      muted(t('searches.optimizer.note')),
      reasons,
      el(
        'div',
        { class: 'actions' },
        optimizer.state === 'enabled'
          ? confirmed(
              'disable-optimizer',
              t('searches.optimizer.disable'),
              t('searches.optimizer.disableQuestion'),
              disableOptimizer,
              context
            )
          : null
      )
    )
  }
  if (!approveOptimizer) {
    return reasons
      ? el('section', { 'aria-label': t('searches.optimizer.title') }, title, reasons)
      : null
  }
  const agent = textField('optimizer-agent', t('experiments.measured.agent'), { value: 'claude' })
  const model = textField('optimizer-model', t('experiments.measured.model'))
  const cost = textField('optimizer-cost', t('searches.optimizer.capMicros'), {
    inputmode: 'decimal'
  })
  const time = textField('optimizer-time', t('searches.optimizer.timeMs'), {
    inputmode: 'decimal'
  })
  const bind = button('approve-optimizer', t('searches.optimizer.approve'), () => {
    const costMicros = Number(cost.querySelector('input').value.trim())
    const activeMs = Number(time.querySelector('input').value.trim())
    if (
      !Number.isInteger(costMicros) ||
      costMicros <= 0 ||
      !Number.isInteger(activeMs) ||
      activeMs <= 0
    ) {
      return
    }
    approveOptimizer({
      agent: agent.querySelector('input').value.trim(),
      model: model.querySelector('input').value.trim(),
      costMicros,
      activeMs
    })
  })
  return el(
    'section',
    { 'aria-label': t('searches.optimizer.title') },
    title,
    muted(t('searches.optimizer.note')),
    agent,
    model,
    cost,
    time,
    reasons,
    el('div', { class: 'actions' }, bind)
  )
}

function goalSection({ file, start }, context) {
  const { t, values } = context
  const { target, metrics, limits } = file
  const paths = (entries) => entries.map((path) => el('div', {}, identifier(path)))
  return el(
    'section',
    { 'aria-label': t('searches.goal') },
    el('h2', {}, t('searches.goal')),
    facts([
      [t('experiments.question'), prose(file.question)],
      [
        t('searches.target'),
        target.value === null
          ? t(`experiments.metric.${target.metric}`)
          : `${t(`experiments.metric.${target.metric}`)}: ${amountText(context, UNITS[target.metric], target.value)}`
      ],
      ...metrics
        .filter(({ limit }) => limit !== null)
        .map(({ id, limit }) => [
          t('searches.limitOf', { name: t(`experiments.metric.${id}`) }),
          amountText(context, UNITS[id], limit)
        ]),
      [
        t('experiments.conditions'),
        file.constraints.map((id) => conditionText(context, id)).join(', ')
      ],
      [t('searches.mayChange'), paths(file.mayChange)],
      file.mayNotChange.length > 0 && [t('searches.mayNotChange'), paths(file.mayNotChange)],
      [t('experiments.minimum'), `${t('experiments.families')}: ${file.minimumUnits}`],
      [t('searches.budget'), amountText(context, 'usd-micros', limits.costMicros)],
      [
        t('experiments.limits'),
        `${amountText(context, 'usd-micros', limits.attemptCostMicros)}, ${amountText(context, 'ms', file.trialTimeoutMs)}`
      ],
      start && [t('searches.deadline'), values.time(start.deadlineAt)],
      [t('experiments.environment'), file.environment],
      [t('experiments.providers'), file.providers],
      [t('experiments.shared'), prose(file.sharedSettings)],
      [t('experiments.author'), values.person(file.author.id)],
      start && [t('searches.startedBy'), `${values.person(start.by)} · ${values.time(start.at)}`]
    ])
  )
}

export function searchPage(data, refusal, shared) {
  const { search, file, progress, brief } = data
  const context = {
    ...shared,
    refusal,
    /** Names what a reason is about. */
    plan: {
      constraints: file.constraints,
      baseline: { id: 'baseline', name: file.baseline.name },
      candidates: []
    }
  }
  const isUnopened = search.state === 'planned' || search.state === 'refused'
  return [
    backButton(context, 'searches.back'),
    heading(search.name),
    search.state === 'planned' ? startSection(data, context) : null,
    search.state === 'refused'
      ? el(
          'section',
          { 'aria-label': context.t('progress') },
          el('h2', {}, stateText(context, search)),
          ...openingReasons('searches.neverStarted', data.refusals, context, false),
          openFolderText(context, search.folders),
          search.folders > 0
            ? button('folders', context.t('experiments.showFolders'), context.showFolders)
            : null
        )
      : null,
    isUnopened ? null : progressSection(data, context),
    progress?.shortlist ? shortlistSection(data, context) : null,
    brief ? briefSection(data, refusal, context) : null,
    progress ? bestSection(data, context) : null,
    progress ? draftsSection(data, context) : null,
    optimizerSection(data, context),
    goalSection(data, context)
  ].filter(Boolean)
}
