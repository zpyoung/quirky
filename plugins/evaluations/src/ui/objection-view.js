import { button } from './datasets-view.js'
import { detectorValues, inputText } from './detector-values.js'
import { el, facts, table } from './element.js'
import { areValid, choice, field, textOf } from './outcome-fields.js'
import { objectionName, objectionState } from './verification-view.js'

const TEXTS = ['title', 'expected', 'observed', 'reproduction', 'evidence']
const RULINGS = ['new-defect', 'false-alarm', 'disputed', 'flaky', 'unresolved']

const identifier = (value) => el('span', { class: 'identifier' }, value)
const prose = (value) => el('span', { class: 'prose' }, value)

function summary({ objection, text }, context) {
  const { t, has, values } = context
  const show = detectorValues(context)
  const reason = text && 'unavailable' in text ? `checks.text.${text.unavailable}` : null
  return el(
    'section',
    { 'aria-label': t('checks.objection') },
    el('h1', { tabindex: -1, 'data-focus': 'heading' }, objectionName(objection, context)),
    facts([
      [t('decision'), objectionState(objection, context)],
      [
        t('checks.raisedBy'),
        objection.detector ? show.detector(objection.detector) : t('hiddenUntilDecided')
      ],
      [t('source.issue'), objection.issues.map(({ id }) => id).join(', ')],
      objection.stageId && [t('stage'), objection.stageId],
      objection.criterion && [t('checks.criterion'), identifier(objection.criterion)],
      ...(text && !reason
        ? TEXTS.filter((name) => text[name]).map((name) => [
            t(name === 'title' ? 'checks.findingTitle' : name),
            prose(text[name])
          ])
        : []),
      reason && [t('checks.finding'), t(has(reason) ? reason : 'checks.text.unreadable')],
      objection.evidence && [
        t('evidence'),
        /^https?:/.test(objection.evidence)
          ? el(
              'a',
              { href: objection.evidence, target: '_blank', rel: 'noreferrer' },
              t('outcomes.open')
            )
          : identifier(objection.evidence)
      ]
    ]),
    table(
      t('checks.reportsOfIt'),
      [t('time'), t('source.run'), t('stage'), t('checks.input')],
      objection.looks.map((look) => [
        values.time(look.at),
        look.runId
          ? button(`run:${look.key}`, look.runId, () => context.openRun(look.runId), 'link')
          : '',
        look.stageId ?? '',
        identifier(inputText(look.input, context))
      ]),
      t('checks.reportsOfIt')
    )
  )
}

function noteFields({ t }) {
  return [
    el('p', { class: 'muted' }, t('checks.sayNote')),
    el(
      'div',
      { class: 'fields' },
      field('checks-note', t('outcomes.why'), el('input', { required: true, maxlength: 500 })),
      field(
        'checks-evidence',
        t('outcomes.evidenceLink'),
        el('input', { type: 'url', maxlength: 2048, placeholder: 'https://' })
      )
    )
  ]
}

function rulingFields({ objection, otherDefects }, { t, say }) {
  const same = otherDefects
    .toSorted((a, b) => Number(b.sameName) - Number(a.sameName))
    .map(({ key, name, sameName }) => [
      `same:${key}`,
      t(sameName ? 'checks.sameAsNamed' : 'checks.sameAs', { name })
    ])
  const chosen = () => {
    const value = textOf('checks-ruling')
    return value.startsWith('same:')
      ? { verdict: 'same-defect', as: value.slice('same:'.length) }
      : { verdict: value }
  }
  return [
    el(
      'div',
      { class: 'fields' },
      field(
        'checks-ruling',
        t('decision'),
        choice(
          [...RULINGS.map((name) => [name, t(`checks.ruling.${name}`)]), ...same],
          'new-defect'
        )
      )
    ),
    el(
      'div',
      { class: 'actions' },
      button('checks-judge', t('checks.saveDecision'), () =>
        say({ action: 'judge-objection', recordKey: objection.key, ruling: chosen() })
      )
    )
  ]
}

function lookActions(look, { t, say, recordKey }) {
  if (look.reason === 'did-not-finish') {
    return ''
  }
  const presence = (present) => () =>
    say({ action: 'confirm-presence', recordKey, visit: look.key, present })
  const eligibility = (eligible) => () =>
    say({ action: 'decide-eligibility', recordKey, detector: look.detector.key, eligible })
  return el(
    'span',
    { class: 'actions' },
    ...(look.reason === 'verdict-unknown'
      ? []
      : [
          button(`present:${look.key}`, t('checks.wasPresent'), presence(true)),
          button(`absent:${look.key}`, t('checks.wasAbsent'), presence(false))
        ]),
    button(`eligible:${look.key}`, t('checks.shouldCatch'), eligibility(true)),
    button(`exempt:${look.key}`, t('checks.notItsJob'), eligibility(false))
  )
}

function defectSection({ defect, canManage }, context) {
  const { t, values } = context
  const show = detectorValues(context)
  const names = (detectors) => detectors.map(show.nameOf).join(', ')
  return el(
    'section',
    { 'aria-label': t('checks.defect') },
    el('h2', {}, t('checks.defect')),
    facts([
      [t('checks.caughtBy'), names(defect.detectors)],
      [t('checks.firstFound'), `${names(defect.firstBy)} · ${values.time(defect.firstAt)}`],
      [
        t('checks.objections'),
        defect.objections.map((objection) => objectionName(objection, context)).join(', ')
      ]
    ]),
    el('h3', {}, t('checks.earlierLooks')),
    el('p', { class: 'muted' }, t('checks.missNote')),
    defect.earlier.length === 0
      ? el('p', { class: 'muted' }, t('checks.noEarlierLooks'))
      : table(
          t('checks.earlierLooks'),
          [
            t('checks.detector'),
            t('time'),
            t('outcome'),
            t('checks.input'),
            t('checks.missed'),
            ...(canManage ? [t('decision')] : [])
          ],
          defect.earlier.map((look) => [
            show.detector(look.detector),
            values.time(look.at),
            t(`checks.outcome.${look.outcome}`),
            identifier(inputText(look.input, context)),
            t(`checks.miss.${look.reason}`),
            ...(canManage ? [lookActions(look, { ...context, recordKey: defect.key })] : [])
          ])
        ),
    defect.earlier.length < defect.earlierCount
      ? el(
          'p',
          { class: 'muted' },
          t('outcomes.groupsShown', { shown: defect.earlier.length, count: defect.earlierCount })
        )
      : null
  )
}

function historySection({ statements }, { t, values }) {
  const said = ({ statement }) => {
    if (statement.about === 'objection') {
      return t(`checks.ruling.${statement.ruling.verdict}`)
    }
    if (statement.about === 'presence') {
      return t(statement.present ? 'checks.wasPresent' : 'checks.wasAbsent')
    }
    return t(statement.eligible ? 'checks.shouldCatch' : 'checks.notItsJob')
  }
  return statements.length === 0
    ? null
    : el(
        'section',
        { 'aria-label': t('history') },
        el('h2', {}, t('history')),
        table(
          t('history'),
          [t('time'), t('decision'), t('by'), t('note'), t('outcomes.evidence')],
          statements
            .toReversed()
            .map((item) => [
              values.time(item.at),
              said(item),
              values.person(item.by),
              prose(item.note),
              item.evidence
                ? el(
                    'a',
                    { href: item.evidence, target: '_blank', rel: 'noreferrer' },
                    t('outcomes.open')
                  )
                : ''
            ])
        )
      )
}

export function objectionResults(data, context) {
  const { t, act, back, operationId } = context
  const backButton = el('div', { class: 'actions' }, button('back', t('checks.back'), back))
  if (!data.objection) {
    return [backButton, el('p', { class: 'muted' }, t('checks.objectionGone'))]
  }
  const say = (input) => {
    if (areValid('checks-note', 'checks-evidence')) {
      act({
        ...input,
        operationId,
        note: textOf('checks-note'),
        evidence: textOf('checks-evidence') || null
      })
    }
  }
  const deciding = { ...context, say }
  return [
    backButton,
    summary(data, context),
    el(
      'section',
      { 'aria-label': t('checks.decide') },
      el('h2', {}, t('checks.decide')),
      data.canManage
        ? [...noteFields(context), ...rulingFields(data, deciding)]
        : el('p', { class: 'muted' }, t('outcomes.manageOnDesktop'))
    ),
    data.defect ? defectSection(data, deciding) : null,
    historySection(data, context)
  ].filter(Boolean)
}
