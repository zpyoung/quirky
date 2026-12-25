import { button, fileButton } from './datasets-view.js'
import { el, facts, table } from './element.js'

const identifier = (value) => el('span', { class: 'identifier' }, value)

function sourceList({ provenance }, t) {
  if (provenance.sources.length === 0) {
    return t('none')
  }
  return el(
    'ul',
    {},
    provenance.sources.map(({ kind, id }) =>
      el('li', {}, `${t(`source.${kind}`)} `, identifier(id))
    )
  )
}

function documentSection(audience, data, { t, texts, showText }) {
  const documents = data.documents.filter((document) => document.audience === audience)
  if (documents.length === 0) {
    return null
  }
  return el(
    'section',
    { 'aria-label': t(`audience.${audience}`) },
    el('h2', {}, t(`audience.${audience}`)),
    el('p', { class: 'muted' }, t(`audienceNote.${audience}`)),
    documents.map(({ id }) => {
      const shown = texts.get(id)
      return el(
        'div',
        { class: 'document' },
        el(
          'button',
          {
            type: 'button',
            'data-focus': `document:${id}`,
            'aria-expanded': String(shown !== undefined),
            onclick: () => showText(id, shown === undefined ? 'open' : 'close')
          },
          t(`document.${id}`)
        ),
        shown ? el('pre', { tabindex: 0, 'aria-label': t(`document.${id}`) }, shown.text) : null,
        shown?.nextOffset
          ? button(`more:${id}`, t('showMoreText'), () => showText(id, 'more'))
          : null
      )
    })
  )
}

function checkSection(data, { t, verify }) {
  return el(
    'section',
    {},
    el('h2', {}, t('checks')),
    el('p', { class: 'muted' }, t('checksNote')),
    data.checks.length === 0
      ? el('p', {}, t('verified.not-run'))
      : table(
          t('checks'),
          ['check', 'outcome', 'details'].map((key) => t(key)),
          data.checks.map(({ part, passed, detail }) => [
            t(`check.${part}`),
            t(passed ? 'passed' : 'failed'),
            passed ? '' : el('span', { class: 'prose' }, detail)
          ])
        ),
    el('div', { class: 'actions' }, button('verify', t('runChecks'), verify))
  )
}

function reviewSection(data, { t, act, say, importCase, note: typed }) {
  const field = (id, key, rows) => {
    const input = el('textarea', { id, rows, maxlength: 2000, 'data-focus': id })
    return { input, row: el('div', {}, el('label', { for: id }, t(key)), input) }
  }
  const note = field('review-note', 'reviewNote', 3)
  note.input.value = typed ?? ''
  const secret = field('redact-text', 'redactText', 2)
  const { caseKey, revision } = data
  const decide = (request) => () => {
    const text = note.input.value.trim()
    if (!text) {
      say(t('noteNeeded'), true)
      note.input.focus()
      return
    }
    act({ ...request, caseKey, note: text })
  }
  const redact = () => {
    const texts = secret.input.value.split('\n').filter((line) => line.trim())
    if (texts.length === 0) {
      say(t('redactNeeded'), true)
      secret.input.focus()
      return
    }
    decide({ action: 'redact', texts })()
  }
  return el(
    'section',
    { 'aria-label': t('review') },
    el('h2', {}, t('review')),
    el('p', { class: 'muted' }, t('reviewGuide')),
    el('div', { class: 'fields wide' }, note.row),
    el(
      'div',
      { class: 'actions' },
      button('admit', t('admit'), decide({ action: 'admitted', revision })),
      button('reject', t('reject'), decide({ action: 'rejected', revision })),
      button('expose', t('markExposed'), decide({ action: 'expose' }))
    ),
    el('h3', {}, t('sensitiveText')),
    el('p', { class: 'muted' }, t('sensitiveNote')),
    el('div', { class: 'fields wide' }, secret.row),
    el(
      'div',
      { class: 'actions' },
      button('redact', t('redact'), redact, 'destructive'),
      button('withdraw', t('withdraw'), decide({ action: 'withdraw' }), 'destructive'),
      fileButton('revise', t('newRevision'), (file) => importCase(file, caseKey))
    )
  )
}

function historySection(data, { t, values }) {
  return el(
    'section',
    {},
    el('h2', {}, t('history')),
    data.earlierEvents > 0
      ? el('p', { class: 'muted' }, t('earlierEvents', { count: data.earlierEvents }))
      : null,
    table(
      t('history'),
      ['time', 'revision', 'event', 'by', 'note'].map((key) => t(key)),
      data.history.map((event) => [
        values.time(event.at),
        String(event.revision),
        t(`event.${event.action}`),
        values.person(event.by),
        el('span', { class: 'prose' }, event.note ?? '')
      ])
    )
  )
}

export function datasetCaseResults(data, context) {
  const { t, back } = context
  const { provenance } = data
  return [
    el('div', { class: 'actions' }, button('back', t('backToDatasets'), back)),
    el('h1', { tabindex: -1, 'data-focus': 'heading' }, data.title),
    facts([
      [t('review'), t(`case.${data.status}`)],
      data.exposures.length > 0 && [
        t('exposed'),
        data.exposures.map((kind) => t(`exposure.${kind}`)).join(' · ')
      ],
      [t('label'), t(`label.${data.label}`)],
      [t('family'), data.family],
      [t('origin'), t(`origin.${provenance.origin}`)],
      [t('confirmedBy'), provenance.confirmation?.detail ?? t('notConfirmed')],
      [t('sources'), sourceList(data, t)],
      provenance.notes && [t('note'), provenance.notes],
      [t('repository'), data.repository],
      [t('taskClass'), t(`task.${data.taskClass}`)],
      [t('risk'), t(`level.${data.risk}`)],
      [t('difficulty'), t(`level.${data.difficulty}`)],
      [t('revision'), String(data.revision)],
      [t('contentDigest'), identifier(data.digest)]
    ]),
    data.documents.length === 0 ? el('p', {}, t('caseErased')) : null,
    documentSection('participant', data, context),
    documentSection('evaluator', data, context),
    data.documents.length > 0 ? checkSection(data, context) : null,
    data.documents.length > 0 ? reviewSection(data, context) : null,
    historySection(data, context)
  ].filter(Boolean)
}
