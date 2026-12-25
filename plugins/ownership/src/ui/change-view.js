import { el, facts, table } from './element.js'

const VERDICTS = ['useful', 'false-objection', 'missed', 'clean']
const WITH_DETAIL = ['not_asked', 'answered']

const identifier = (value) => el('span', { class: 'identifier' }, value)
const list = (items) =>
  el(
    'ul',
    {},
    items.map((item) => el('li', {}, item))
  )

function reasonText(reason, { t, label }) {
  const at = reason.indexOf(':')
  const kind = at === -1 ? reason : reason.slice(0, at)
  const detail = at === -1 ? '' : reason.slice(at + 1)
  if (kind === 'conflict') {
    return t('conflictWith', { change: detail })
  }
  return WITH_DETAIL.includes(kind)
    ? `${label('reason', kind)}: ${label(kind === 'answered' ? 'outcome' : 'blocked', detail)}`
    : label('reason', label('class', kind))
}

function changeState(change) {
  if (change.status === 'closed') {
    return 'closed'
  }
  if (change.held) {
    return 'held'
  }
  return change.unverified || change.domains.some(({ coverage }) => !coverage.covered)
    ? 'uncovered'
    : 'covered'
}

export function changeSection(data, { t, label, time, openChange }) {
  return el(
    'section',
    { 'aria-label': t('changes') },
    el('h2', {}, t('changes')),
    data.changes.length === 0
      ? el('p', { class: 'muted' }, t('noChanges'))
      : table(
          t('changes'),
          [t('change'), t('state'), t('workspace'), t('review'), t('checked')],
          data.changes.map((change) => [
            el(
              'button',
              {
                type: 'button',
                class: 'link',
                'data-focus': `change:${change.id}`,
                onclick: () => openChange(change.id)
              },
              change.title
            ),
            t(`change.${changeState(change)}`),
            identifier(change.workspaceId.replace(/^\w+:/, '')),
            change.assessment ? label('verdict', change.assessment.verdict) : t('notReviewed'),
            time(change.updatedAt)
          ])
        ),
    data.changeCount > data.changes.length
      ? el(
          'p',
          { class: 'muted' },
          t('showingLatest', { shown: data.changes.length, count: data.changeCount })
        )
      : null
  )
}

function consultationFacts(consultation, { t, label, time }) {
  if (!consultation) {
    return []
  }
  const waiting = !['settled', 'withdrawn'].includes(consultation.state)
  return [
    [t('question'), label('question', consultation.state)],
    consultation.outcome && [t('answer'), label('outcome', consultation.outcome)],
    waiting && [
      t('answerBy'),
      consultation.overdue
        ? t('overdueSince', { time: time(consultation.deadlineAt) })
        : time(consultation.deadlineAt)
    ]
  ]
}

function domainReview(change, review, context) {
  const { t, canManage, button, act, field, draft } = context
  const { domain, coverage, constraints } = review
  const reason = `exception:${change.id}:${domain}`
  return el(
    'section',
    { class: 'domain', 'aria-label': review.label },
    el('h3', {}, review.label),
    facts([
      [t('mode'), t(review.enforced ? 'enforced' : 'advisory')],
      [t('state'), t(coverage.covered ? 'change.covered' : 'notCovered')],
      coverage.covered
        ? [
            t('coveredBy'),
            list(
              coverage.by.map(({ kind, reference }) =>
                el('span', {}, `${t(`by.${kind}`)} `, identifier(reference))
              )
            )
          ]
        : [t('why'), list(coverage.reasons.map((entry) => reasonText(entry, context)))],
      [t('files'), String(review.pathCount)],
      review.mechanisms.length > 0 && [
        t(review.classes.includes('competing') ? 'existingOwner' : 'behaviors'),
        list(review.mechanisms.map(identifier))
      ],
      ...consultationFacts(review.consultation, context)
    ]),
    constraints.length > 0
      ? el('div', {}, el('strong', {}, t('constraints')), list(constraints))
      : null,
    canManage && !coverage.covered && change.status === 'open' && !change.unverified
      ? el(
          'div',
          { class: 'fields' },
          field(reason, t('exceptionReason'), 'textarea', { rows: 2, maxlength: 2000 }),
          el(
            'div',
            { class: 'actions wide' },
            button(
              `allow:${domain}`,
              t('allowException'),
              () =>
                act({
                  action: 'exception.add',
                  changeId: change.id,
                  domain,
                  basis: review.basis,
                  reason: draft(reason).trim()
                }),
              { 'aria-label': t('allowExceptionFor', { domain: review.label }) }
            )
          )
        )
      : null
  )
}

function assessmentSection(change, context) {
  const { t, label, canManage, button, act, field, draft } = context
  const { assessment } = change
  const name = (part) => `review:${change.id}:${part}`
  const saved = assessment
    ? facts([
        [t('verdict'), label('verdict', assessment.verdict)],
        [t('minutes'), assessment.minutes === null ? t('unknown') : String(assessment.minutes)],
        assessment.note && [t('note'), el('span', { class: 'prose' }, assessment.note)],
        [t('reviewedBy'), assessment.actor]
      ])
    : null
  const save = () => {
    const minutes = draft(name('minutes'))
    return act({
      action: 'change.assess',
      changeId: change.id,
      verdict: draft(name('verdict')) || VERDICTS[0],
      minutes: minutes === '' ? null : Number(minutes),
      note: draft(name('note')).trim()
    })
  }
  return el(
    'section',
    { 'aria-label': t('review') },
    el('h2', {}, t('review')),
    el('p', { class: 'muted' }, t(change.checked ? 'reviewNote' : 'reviewNeedsCheck')),
    saved,
    canManage && change.checked
      ? el(
          'div',
          { class: 'fields' },
          field(
            name('verdict'),
            t('verdict'),
            'select',
            {},
            VERDICTS.map((verdict) => el('option', { value: verdict }, label('verdict', verdict)))
          ),
          field(name('minutes'), t('minutes'), 'input', { type: 'number', min: 0, max: 100000 }),
          field(name('note'), t('note'), 'textarea', { rows: 2, maxlength: 2000 }),
          el('div', { class: 'actions wide' }, button('review', t('saveReview'), save))
        )
      : null
  )
}

export function changeResults(change, context) {
  const { t, label, time, back, canManage, button, act } = context
  const backButton = el(
    'div',
    { class: 'actions' },
    button('back', t('back'), back),
    canManage && change?.status === 'open'
      ? button('close', t('closeChange'), () =>
          act({ action: 'change.close', changeId: change.id })
        )
      : null
  )
  if (!change) {
    return [backButton, el('p', {}, t('changeGone'))]
  }
  return [
    backButton,
    el('h1', { tabindex: -1, 'data-focus': 'heading' }, change.title),
    facts([
      [t('state'), t(`change.${changeState(change)}`)],
      [t('change'), identifier(change.id)],
      [t('lead'), change.lead],
      [t('workspace'), identifier(change.workspaceId)],
      change.head && [t('commit'), identifier(change.head.slice(0, 12))],
      change.unverified && [t('unread'), label('unread', change.unverified)]
    ]),
    el(
      'section',
      { 'aria-label': t('domains') },
      el('h2', {}, t('domains')),
      change.domains.length === 0
        ? el('p', { class: 'muted' }, t('noDomains'))
        : change.domains.map((review) => domainReview(change, review, context))
    ),
    change.exceptions.length === 0
      ? null
      : el(
          'section',
          { 'aria-label': t('exceptions') },
          el('h2', {}, t('exceptions')),
          table(
            t('exceptions'),
            [t('domain'), t('reason'), t('files'), t('allowedBy'), t('time')],
            change.exceptions.map((entry) => [
              entry.domain,
              el('span', { class: 'prose' }, entry.reason),
              String(entry.paths),
              entry.actor,
              time(entry.at)
            ])
          )
        ),
    assessmentSection(change, context)
  ].filter(Boolean)
}
