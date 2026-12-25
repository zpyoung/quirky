import { button } from './datasets-view.js'
import { el, facts } from './element.js'
import { confirmed, heading, muted, prose } from './experiment-view.js'
import { changeName, field, list, patternName } from './findings-view.js'

const DISMISSIBLE = [
  'draft',
  'in-review',
  'authorized',
  'queued',
  'searching',
  'testing',
  'evaluated'
]
const APPROVABLE = ['in-review', 'searching', 'evaluated']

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
  const key = `improvements.template.${data.patternId}`
  return !data.isByAgent && has(key) ? t(key) : data.hypothesis.statement
}

function approval(data, context) {
  const { t, act, sayAmount } = context
  const left = Math.max(0, data.spendLimitMicros - data.spend.chargedMicros - data.spend.heldMicros)
  const label = (micros) => t('improvements.approve', { limit: moneyText(context, micros) })
  const row = field('approve-limit', t('improvements.approveLimit'), {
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
  const row = field('dismiss-reason', t('improvements.why'), { maxlength: 1000 })
  const dismiss = () => {
    const reason = row.querySelector('input').value.trim()
    if (reason === '') {
      sayWhy()
      return
    }
    act({ action: 'dismiss', shownDigest: data.digest, reason })
  }
  return [
    el('div', { class: 'fields wide' }, row),
    el(
      'div',
      { class: 'actions' },
      button('dismiss', t('improvements.dismiss'), dismiss, 'destructive')
    )
  ]
}

/** The next step only. Work that can't run here says so instead of offering a button that fails. */
function nextStep(data, context) {
  const { t, reasonText, act } = context
  const { status, change, authorization } = data
  if (status === 'stale') {
    return el('p', {}, t('improvements.stale'))
  }
  if (change.kind === 'product-code' && DISMISSIBLE.includes(status)) {
    return el('p', {}, t('improvements.forIssue'))
  }
  const isWaiting = ['draft', 'in-review', 'authorized', 'queued'].includes(status)
  if (isWaiting && !data.searchAvailable) {
    return el('p', {}, reasonText({ code: 'search_unavailable', subject: null }))
  }
  const single = (name) => el('div', { class: 'actions' }, name)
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
    default:
      return null
  }
}

function verdictSection({ verdicts }, { t, reasonText, act }) {
  return verdicts.length === 0
    ? null
    : el(
        'section',
        { 'aria-label': t('results') },
        el('h2', {}, t('results')),
        verdicts.map(({ id, outcome, reasons }) => [
          el('p', {}, t(`improvements.outcome.${outcome}`)),
          reasons.length > 0
            ? list(reasons.map(reasonText))
            : el(
                'div',
                { class: 'actions' },
                button(`offer:${id}`, t('improvements.offer'), () =>
                  act({ action: 'offer', verdictId: id })
                )
              )
        ])
      )
}

function workSection(data, context) {
  const { t, reasonText } = context
  const { spend, work } = data
  return work.length === 0
    ? null
    : el(
        'section',
        { 'aria-label': t('improvements.work') },
        el('h2', {}, t('improvements.work')),
        facts([
          [t('improvements.spent'), moneyText(context, spend.chargedMicros)],
          [t('improvements.held'), moneyText(context, spend.heldMicros)]
        ]),
        spend.hasUnknownCost ? el('p', {}, t('improvements.unknownCost')) : null,
        list(
          work.map(({ status, refusal }) =>
            refusal
              ? `${t('improvements.notStarted')} ${reasonText(refusal)}`
              : t(`improvements.work.${status}`)
          )
        )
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
      [t('taskClass'), cohort.taskClass],
      [t('risk'), cohort.risk],
      [t('improvements.goal'), t('improvements.goalText', { percent })],
      [t('improvements.spendLimit'), moneyText(context, data.spendLimitMicros)],
      change.kind === 'objective' && [
        t('improvements.mayChange'),
        change.parts.map((part) => t(`improvements.part.${part}`)).join(', ')
      ],
      change.kind === 'objective' && [t('improvements.attempts'), String(change.limits.attempts)],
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
  const canApprove = APPROVABLE.includes(status) && data.searchAvailable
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
    nextStep(data, context),
    canApprove && data.change.kind !== 'product-code' ? approval(data, context) : null,
    verdictSection(data, context),
    workSection(data, context),
    draftSection(data, context),
    historySection(data, context),
    DISMISSIBLE.includes(status) ? dismissal(data, context) : null
  ]
    .flat()
    .filter(Boolean)
}
