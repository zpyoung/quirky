import { el, facts, table } from './element.js'

const PARTITIONS = ['development', 'validation', 'holdout']

/** A visible button that opens the file picker, because a file input can't be styled or renamed. */
export function fileButton(name, text, onFile) {
  const input = el('input', {
    type: 'file',
    accept: '.json,application/json',
    hidden: true,
    'aria-label': text,
    onchange: () => {
      const [file] = input.files
      input.value = ''
      if (file) {
        onFile(file)
      }
    }
  })
  return el(
    'span',
    {},
    input,
    el('button', { type: 'button', 'data-focus': name, onclick: () => input.click() }, text)
  )
}

export function button(name, text, onclick, className) {
  return el('button', { type: 'button', 'data-focus': name, class: className, onclick }, text)
}

function caseTable({ cases }, { t, openCase }) {
  return table(
    t('cases'),
    [
      'case',
      'label',
      'family',
      'partition',
      'review',
      'checks',
      'risk',
      'difficulty',
      'origin'
    ].map((key) => t(key)),
    cases.map((item) => [
      button(`case:${item.caseKey}`, item.title, () => openCase(item.caseKey), 'link'),
      t(`label.${item.label}`),
      item.family,
      item.partition ? t(`partition.${item.partition}`) : t('notFrozen'),
      [t(`case.${item.status}`), ...item.exposures.map((kind) => t(`exposure.${kind}`))].join(
        ' · '
      ),
      t(`verified.${item.verified}`),
      t(`level.${item.risk}`),
      t(`level.${item.difficulty}`),
      t(`origin.${item.origin}`)
    ])
  )
}

function freezeSection({ families, familyCount, freeze }, { t, values, act }) {
  const selects = families.map(({ family, partition }) => {
    const select = el(
      'select',
      { id: `partition-${family}`, 'data-focus': `partition:${family}` },
      ['', ...PARTITIONS].map((name) =>
        el('option', { value: name }, name ? t(`partition.${name}`) : t('leaveOut'))
      )
    )
    select.value = partition ?? ''
    return { family, select }
  })
  const chosen = () =>
    Object.fromEntries(
      selects.flatMap(({ family, select }) => (select.value ? [[family, select.value]] : []))
    )
  return el(
    'section',
    { 'aria-label': t('partitions') },
    el('h2', {}, t('partitions')),
    el('p', { class: 'muted' }, t('partitionsNote')),
    freeze
      ? el(
          'p',
          {},
          t('frozen', { number: freeze.number, time: values.time(freeze.at) }),
          ' ',
          freeze.shortfalls.length > 0 ? el('strong', {}, t('exploratory')) : null
        )
      : el('p', { class: 'muted' }, t('neverFrozen')),
    freeze && freeze.shortfalls.length > 0
      ? el(
          'ul',
          {},
          freeze.shortfalls.map(({ partition, reason, detail }) =>
            el(
              'li',
              {},
              `${t(`partition.${partition}`)}: ${t(`shortfall.${reason}`)}${detail ? ` (${detail})` : ''}`
            )
          )
        )
      : null,
    families.length === 0
      ? el('p', { class: 'muted' }, t('noAdmitted'))
      : [
          el(
            'div',
            { class: 'fields' },
            selects.map(({ family, select }) =>
              el('div', {}, el('label', { for: select.id }, family), select)
            )
          ),
          familyCount > families.length
            ? el(
                'p',
                { class: 'muted' },
                t('moreFamilies', { shown: families.length, count: familyCount })
              )
            : null,
          el(
            'div',
            { class: 'actions' },
            button('freeze', t('freeze'), () => act({ action: 'freeze', partitions: chosen() }))
          )
        ]
  )
}

function releaseSection({ blockers, experiments, unreplayable }, { t }) {
  return el(
    'section',
    { 'aria-label': t('releaseUse') },
    el('h2', {}, t('releaseUse')),
    blockers.length === 0
      ? el('p', {}, t('releaseReady'))
      : [
          el('p', {}, el('strong', {}, t('releaseBlocked'))),
          el(
            'ul',
            {},
            blockers.map((reason) => el('li', {}, t(`blocker.${reason}`)))
          )
        ],
    facts([
      [t('experiments'), String(experiments)],
      unreplayable > 0 && [t('unreplayable'), String(unreplayable)]
    ])
  )
}

export function datasetsResults(data, context) {
  const { t, act, importCase, turnPage } = context
  const { total, offset, cases } = data
  return [
    el(
      'section',
      {},
      el('h2', {}, t('cases')),
      el('p', { class: 'muted' }, t('casesNote')),
      el(
        'div',
        { class: 'actions' },
        button('add-seeds', t('addSeeds'), () => act({ action: 'add-seeds', set: 'pipeline' })),
        button('add-behavior-seeds', t('behavior.addSeeds'), () =>
          act({ action: 'add-seeds', set: 'behavior' })
        ),
        fileButton('import', t('importCase'), (file) => importCase(file))
      ),
      el('p', { class: 'muted' }, t('seedsNote')),
      el('p', { class: 'muted' }, t('behavior.seedsNote')),
      total === 0
        ? el('p', { class: 'muted' }, t('noCases'))
        : [
            caseTable(data, context),
            total > cases.length
              ? el(
                  'div',
                  { class: 'actions' },
                  el(
                    'span',
                    { class: 'muted' },
                    t('shownRange', { from: offset + 1, to: offset + cases.length, count: total })
                  ),
                  offset > 0 ? button('previous', t('previous'), () => turnPage(-1)) : null,
                  offset + cases.length < total
                    ? button('next', t('next'), () => turnPage(1))
                    : null
                )
              : null
          ]
    ),
    freezeSection(data, context),
    releaseSection(data, context)
  ]
}

/** What a person can do once nothing can open the private cases any more. */
export function lostKeySection({ t, isConfirming, ask, remove }) {
  return el(
    'section',
    { 'aria-label': t('lostKey') },
    el('h2', {}, t('lostKey')),
    el('p', {}, t('lostKeyNote')),
    el('p', {}, t('lostKeySource')),
    el('p', { class: 'muted' }, t('lostKeyDeletes')),
    el(
      'div',
      { class: 'actions' },
      isConfirming
        ? [
            el('span', {}, t('deleteUnreadableQuestion')),
            button('confirm', t('deleteUnreadableConfirm'), remove, 'destructive'),
            button('cancel', t('cancel'), () => ask(false))
          ]
        : button('delete-unreadable', t('deleteUnreadable'), () => ask(true), 'destructive')
    )
  )
}

/** What someone who may not see the answers gets, such as a paired phone. */
export function datasetCounts({ counts }, { t }) {
  return [
    el(
      'section',
      { 'aria-label': t('cases') },
      el('h2', {}, t('cases')),
      facts(
        ['draft', 'admitted', 'rejected', 'withdrawn'].map((status) => [
          t(`case.${status}`),
          String(counts[status] ?? 0)
        ])
      ),
      el('p', { class: 'muted' }, t('datasetsOnDesktop'))
    )
  ]
}

export function runOutputResults({ outputs }, { t, values, back, curate }) {
  return [
    el('div', { class: 'actions' }, button('back', t('backToRun'), back)),
    el('h1', { tabindex: -1, 'data-focus': 'heading' }, t('makeCase')),
    el('p', {}, t('makeCaseNote')),
    outputs.length === 0
      ? el('p', { class: 'muted' }, t('noOutputs'))
      : table(
          t('handovers'),
          ['stage', 'attempt', 'member', 'time', 'commit', 'answersFile'].map((key) => t(key)),
          outputs.map((output) => [
            output.stageId,
            String(output.attempt ?? t('unknown')),
            output.member,
            values.time(output.at),
            el('span', { class: 'identifier' }, output.head?.slice(0, 10) ?? t('unknown')),
            output.problem
              ? t(`output.${output.problem}`)
              : fileButton(`output:${output.key}`, t('chooseAnswers'), (file) =>
                  curate(output.key, file)
                )
          ])
        )
  ]
}
