import { button } from './datasets-view.js'
import { el, facts, textField } from './element.js'
import { confirmed, heading, muted, prose, withdrawnText } from './experiment-view.js'
import { changeName, list, patternName } from './findings-view.js'
import { riskName, taskName } from './frontier-view.js'

const DISMISSIBLE = [
  'draft',
  'in-review',
  'authorized',
  'queued',
  'searching',
  'testing',
  'evaluated'
]
const UNSTARTED = ['draft', 'in-review', 'authorized', 'queued']
/** Only these reasons go away when a person approves more. */
const ABOUT_MONEY = [
  'budget_missing',
  'limit_above_authorization',
  'limit_above_remaining',
  'usage_unknown'
]

/** Micros, or null for anything but a plain positive amount. */
export function dollars(text) {
  const micros = /^\d{1,7}([.,]\d{1,2})?$/.test(text)
    ? Math.round(Number(text.replace(',', '.')) * 1_000_000)
    : 0
  return micros > 0 ? micros : null
}

const moneyText = ({ values }, micros) => values.total({ totals: [{ currency: 'USD', micros }] })

/** Agents write these words, so a template's own are shown in the reader's language instead. */
function whatText(data, context) {
  const { t, has } = context
  const responseKey =
    data.contrast?.kind === 'intervention'
      ? `improvements.responseTemplate.${data.contrast.taken}-${data.contrast.instead}`
      : null
  const key = `improvements.template.${data.patternId}`
  if (!data.isByAgent && responseKey && has(responseKey)) {
    return t(responseKey)
  }
  return !data.isByAgent && has(key) ? t(key) : data.hypothesis.statement
}

function approval(data, context) {
  const { t, act, sayAmount } = context
  const left = Math.max(0, data.spendLimitMicros - data.spend.chargedMicros - data.spend.heldMicros)
  const label = (micros) => t('improvements.approve', { limit: moneyText(context, micros) })
  const row = textField('approve-limit', t('improvements.approveLimit'), {
    inputmode: 'decimal',
    value: String(left / 1_000_000),
    onchange: () => {
      approve.textContent = label(dollars(input.value.trim()) ?? left)
    }
  })
  const input = row.querySelector('input')
  const approve = button('approve', label(left), () => {
    const budgetMicros = dollars(input.value.trim())
    if (budgetMicros === null) {
      sayAmount()
      return
    }
    act({ action: 'authorize', shownDigest: data.digest, budgetMicros })
  })
  return [
    muted(t('improvements.onlyYou')),
    el('div', { class: 'fields' }, row),
    el('div', { class: 'actions' }, approve)
  ]
}

function dismissal(data, { t, act, sayWhy }) {
  const row = textField('dismiss-reason', t('improvements.why'), { maxlength: 1000 })
  const dismiss = () => {
    const reason = row.querySelector('input').value.trim()
    if (reason === '') {
      sayWhy()
      return
    }
    act({ action: 'dismiss', shownDigest: data.digest, reason })
  }
  return [
    UNSTARTED.includes(data.status) ? muted(t('improvements.whyShared')) : null,
    el('div', { class: 'fields wide' }, row),
    el(
      'div',
      { class: 'actions' },
      button('dismiss', t('improvements.dismiss'), dismiss, 'destructive')
    )
  ]
}

const single = (control) => el('div', { class: 'actions' }, control)

const problemText = ({ t, has }, problem) =>
  has(`problem.${problem}`) ? t(`problem.${problem}`) : t('problem.other', { reason: problem })

function reasonsWhy(key, reasons, { t, reasonText }) {
  const lines = [...new Set(reasons.map(reasonText))]
  return [
    el('p', {}, t(key)),
    el(
      'ul',
      { 'aria-label': t(key) },
      lines.map((line) => el('li', {}, line))
    )
  ]
}

/** What will be tried, before anyone approves money for it. */
function searchPlan({ searchPreview }, context) {
  const { t } = context
  if (searchPreview.problem) {
    return el('p', {}, problemText(context, searchPreview.problem))
  }
  const { cases, families, attempts, reasons } = searchPreview
  return el(
    'section',
    { 'aria-label': t('improvements.search') },
    el('h2', {}, t('improvements.search')),
    facts([
      [t('cases'), String(cases)],
      [t('experiments.families'), String(families)],
      [t('searches.attemptsPerDraft'), String(attempts)]
    ]),
    reasons.length === 0
      ? muted(t('searches.retires'))
      : reasonsWhy('searches.refused', reasons, context)
  )
}

const canSearch = ({ searchPreview }) =>
  searchPreview !== null && !searchPreview.problem && searchPreview.reasons.length === 0

/** The step after the search. It uses up the validation cases, so a person starts it. */
function comparisonStep({ comparison }, context) {
  const { t, act } = context
  if (comparison.problem) {
    return el('p', {}, problemText(context, comparison.problem))
  }
  const { preview } = comparison
  if (preview === null) {
    return null
  }
  const { digest, names, withdrawals, cases, families, attempts, limitMicros, reasons } = preview
  const named = names.map((name, index) =>
    withdrawals[index] ? `${name} (${withdrawnText(context, withdrawals[index])})` : name
  )
  const text = t('improvements.compare')
  return el(
    'section',
    { 'aria-label': text },
    el('h2', {}, text),
    facts([
      [t('searches.shortlist'), named.join(', ')],
      [t('cases'), String(cases)],
      [t('experiments.families'), String(families)],
      [t('experiments.attempts'), String(attempts)],
      [t('improvements.canCost'), moneyText(context, limitMicros)]
    ]),
    reasons.length === 0
      ? confirmed(
          'compare',
          text,
          t('experiments.shortlistNote'),
          () => act({ action: 'compare', shownDigest: digest }),
          context
        )
      : reasonsWhy('improvements.cantCompare', reasons, context)
  )
}

function searchStep(data, context) {
  const { t } = context
  const { search } = data
  if (search === null) {
    return null
  }
  if (['empty', 'refused'].includes(search.state)) {
    return el('p', {}, t('improvements.noShortlist'))
  }
  return data.comparison.preview === null
    ? el('p', {}, t('improvements.searchOpen'))
    : comparisonStep(data, context)
}

const STALE = {
  'parent-changed': 'improvements.stale',
  'search-expired': 'improvements.expired',
  'cases-changed': 'reason.search_unavailable'
}

/** Whatever made it out of date is the last thing that happened to it. */
const staleText = ({ history }) => STALE[history.at(-1)?.type] ?? 'improvements.stale'

/** The next step only. Work that can't run here says so instead of offering a button that fails. */
function nextStep(data, context) {
  const { t, reasonText, act } = context
  const { status, change, authorization } = data
  if (status === 'stale') {
    return el('p', {}, t(staleText(data)))
  }
  if (change.kind === 'product-code' && DISMISSIBLE.includes(status)) {
    return el('p', {}, t('improvements.forIssue'))
  }
  if (UNSTARTED.includes(status)) {
    if (!data.searchAvailable) {
      return el('p', {}, reasonText({ code: 'search_unavailable', subject: null }))
    }
    if (!canSearch(data)) {
      return null
    }
  }
  switch (status) {
    case 'draft':
      return single(button('submit', t('improvements.submit'), () => act({ action: 'submit' })))
    case 'authorized':
      return single(button('queue', t('improvements.queue'), () => act({ action: 'queue' })))
    case 'queued':
      return confirmed(
        'launch',
        t('improvements.launch'),
        t('improvements.paid', { limit: moneyText(context, authorization.budgetMicros) }),
        () => act({ action: 'launch' }),
        context
      )
    case 'searching':
      return searchStep(data, context)
    case 'testing':
      return el(
        'p',
        {},
        t(
          data.work.at(-1)?.status === 'closed'
            ? 'improvements.comparisonEnded'
            : 'improvements.comparisonOpen'
        )
      )
    default:
      return null
  }
}

/** Again during a search, because its costs can use up what was meant for the comparison. */
function canApprove({ status, change, comparison, ...data }) {
  if (change.kind === 'product-code') {
    return false
  }
  return status === 'in-review'
    ? data.searchAvailable && canSearch(data)
    : status === 'searching' &&
        Boolean(comparison.preview?.reasons.some(({ code }) => ABOUT_MONEY.includes(code)))
}

function verdictSection({ verdicts }, context) {
  const { t, reasonText } = context
  return verdicts.length === 0
    ? null
    : el(
        'section',
        { 'aria-label': t('results') },
        el('h2', {}, t('results')),
        verdicts.map(({ outcome, withdrawal, reasons }) => [
          el('p', {}, t(`improvements.outcome.${outcome}`)),
          withdrawal ? el('p', {}, withdrawnText(context, withdrawal)) : null,
          list(reasons.map(reasonText))
        ])
      )
}

function workLine({ kind, status, reference, refusal }, { t, reasonText, openWork }) {
  const name = t(`improvements.${kind}`)
  const state = refusal
    ? `${t('improvements.notStarted')} ${reasonText(refusal)}`
    : t(`improvements.work.${status}`)
  return [
    reference ? button(`work:${reference}`, name, () => openWork(kind, reference), 'link') : name,
    ` · ${state}`
  ]
}

/** Nothing counts as spent until the work ends, so a sum before that isn't the whole cost. */
function spentText(context, { chargedMicros, heldMicros }) {
  const { t } = context
  const known = moneyText(context, chargedMicros)
  if (heldMicros === 0) {
    return known
  }
  return chargedMicros === 0 ? t('unavailable') : t('atLeast', { count: known })
}

function workSection(data, context) {
  const { t } = context
  const { spend, work } = data
  return work.length === 0
    ? null
    : el(
        'section',
        { 'aria-label': t('improvements.work') },
        el('h2', {}, t('improvements.work')),
        facts([
          [t('improvements.spent'), spentText(context, spend)],
          [t('improvements.held'), moneyText(context, spend.heldMicros)]
        ]),
        spend.hasUnknownCost ? el('p', {}, t('improvements.unknownCost')) : null,
        list(work.map((item) => workLine(item, context)))
      )
}

function draftSection(data, context) {
  const { t, language, values } = context
  const { change, hypothesis, pipeline, cohort } = data
  const percent = new Intl.NumberFormat(language, { style: 'percent' }).format(
    hypothesis.minimumEffect
  )
  const words = (lines) => list(lines.map(prose))
  return el(
    'section',
    { 'aria-label': t('improvements.plan') },
    el('h2', {}, t('improvements.plan')),
    facts([
      [t('improvements.state'), t(`improvements.status.${data.status}`)],
      data.patternId && [t('improvements.pattern'), patternName(context, data.patternId)],
      [t('improvements.pipeline'), `${pipeline.id} · ${values.revision(pipeline)}`],
      [t('taskClass'), taskName(context, cohort.taskClass)],
      [t('risk'), riskName(context, cohort.risk)],
      [t('improvements.goal'), t('improvements.goalText', { percent })],
      [t('improvements.spendLimit'), moneyText(context, data.spendLimitMicros)],
      change.kind === 'objective' && [
        t('improvements.mayChange'),
        change.parts.map((part) => t(`improvements.part.${part}`)).join(', ')
      ],
      change.kind === 'objective' && [t('improvements.drafts'), String(change.limits.attempts)],
      change.kind === 'objective' && [
        t('improvements.until'),
        values.time(change.limits.deadlineAt)
      ]
    ]),
    change.kind === 'product-code' ? el('p', { class: 'prose' }, change.body) : null,
    data.isByAgent
      ? el(
          'details',
          {},
          el('summary', { 'data-focus': 'agent-words' }, t('improvements.agentWords')),
          el('h3', {}, t('improvements.wrongIf')),
          words(hypothesis.falsifiers),
          el('h3', {}, t('improvements.rejectIf')),
          words(data.rejectionConditions),
          el('h3', {}, t('improvements.mustNotChange')),
          words(data.negativeCases),
          el('h3', {}, t('improvements.goBackIf')),
          words(data.rollbackTriggers)
        )
      : null
  )
}

const historySection = ({ history }, { t, has, values }) =>
  el(
    'section',
    { 'aria-label': t('improvements.history') },
    el('h2', {}, t('improvements.history')),
    list(
      history.map(({ type, at }) => {
        const key = `improvements.event.${type}`
        return `${values.time(at)} · ${has(key) ? t(key) : type}`
      })
    )
  )

export function proposalPage(data, context) {
  const { t, back } = context
  const { status, authorization } = data
  return [
    el('div', { class: 'actions' }, button('back', t('improvements.back'), back)),
    heading(changeName(data, context)),
    el('p', { class: 'prose' }, whatText(data, context)),
    data.isByAgent ? muted(t('improvements.byAgent')) : null,
    data.isEvidenceStale ? el('p', {}, t('reason.evidence_stale')) : null,
    authorization
      ? muted(t('improvements.approved', { limit: moneyText(context, authorization.budgetMicros) }))
      : null,
    data.dismissal ? el('p', { class: 'prose' }, data.dismissal.reason) : null,
    UNSTARTED.includes(status) && data.searchPreview ? searchPlan(data, context) : null,
    nextStep(data, context),
    canApprove(data) ? approval(data, context) : null,
    verdictSection(data, context),
    workSection(data, context),
    draftSection(data, context),
    historySection(data, context),
    DISMISSIBLE.includes(status) ? dismissal(data, context) : null
  ]
    .flat()
    .filter(Boolean)
}
