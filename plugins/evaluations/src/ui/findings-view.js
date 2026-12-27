import { button } from './datasets-view.js'
import { el, facts, table } from './element.js'
import { muted } from './experiment-view.js'
import { riskName, taskName } from './frontier-view.js'

const WINDOWS = [4, 12, 26]

export const field = (id, text, attributes) =>
  el(
    'div',
    {},
    el('label', { for: id }, text),
    el('input', { id, type: 'text', autocomplete: 'off', 'data-focus': id, ...attributes })
  )

export const list = (items) =>
  el(
    'ul',
    {},
    items.map((item) => el('li', {}, item))
  )

/** A pattern from a newer worker has no name here, so its ID is shown. */
export function patternName({ t, has }, id) {
  const key = `improvements.pattern.${id}`
  return has(key) ? t(key) : id
}

/** An agent names its draft. The panel's own are named after what they are for. */
export const changeName = ({ isByAgent, title, patternId }, context) =>
  isByAgent || !patternId ? title : patternName(context, patternId)

function lookSection(data, { t, has, language, values, analyze, setWeekly }) {
  const weeks = el(
    'select',
    { id: 'improvement-weeks', 'data-focus': 'improvement-weeks' },
    WINDOWS.map((count) =>
      el(
        'option',
        { value: count, selected: count === 12 },
        t('improvements.weeks', { count: String(count) })
      )
    )
  )
  const weekly = el('input', {
    type: 'checkbox',
    id: 'improvement-weekly',
    'data-focus': 'improvement-weekly',
    checked: data.isWeekly,
    onchange: () => setWeekly(weekly.checked)
  })
  const kinds = data.notLookedFor.map((id) =>
    has(`improvements.later.${id}`) ? t(`improvements.later.${id}`) : id
  )
  return [
    data.hasRule
      ? el(
          'div',
          { class: 'actions' },
          el('label', { for: 'improvement-weeks' }, t('improvements.window')),
          weeks,
          button('analyze', t('improvements.analyze'), () => analyze(Number(weeks.value)))
        )
      : el('p', {}, t('problem.no_outcome_rule')),
    el('label', { class: 'choice', for: 'improvement-weekly' }, weekly, t('improvements.weekly')),
    data.isRunning ? el('p', {}, t('improvements.running')) : null,
    data.last
      ? muted(
          t('improvements.last', {
            time: values.time(data.last.finishedAt),
            from: values.time(data.last.window.from),
            to: values.time(data.last.window.to)
          })
        )
      : null,
    kinds.length > 0
      ? muted(
          t('improvements.notLookedFor', { kinds: new Intl.ListFormat(language).format(kinds) })
        )
      : null
  ]
}

const outcomeText = ({ succeeded, failed, unknown }, { t }) =>
  t('improvements.outcomes', {
    succeeded: String(succeeded),
    failed: String(failed),
    unknown: String(unknown)
  })

function runLinks(name, { count, runIds }, { t, openRun }) {
  if (count === 0) {
    return t('none')
  }
  const left = count - runIds.length
  return el(
    'div',
    { class: 'actions' },
    runIds.map((runId) => button(`${name}:${runId}`, runId, () => openRun(runId), 'link')),
    left > 0 ? t('improvements.moreRuns', { count: String(left) }) : null
  )
}

/** Only what a person decides about a draft. The rest is fixed, so the draft has another author. */
function draftForm({ id }, { t, draft, stopDrafting }) {
  const root = el(
    'div',
    { class: 'fields wide' },
    field('draft-environment', t('improvements.environment')),
    field('draft-providers', t('experiments.providers')),
    field('draft-limit', t('improvements.spendLimit'), { inputmode: 'decimal' }),
    field('draft-attempt-limit', t('improvements.attemptLimit'), { inputmode: 'decimal' }),
    field('draft-until', t('improvements.until'), { type: 'date' })
  )
  const read = (name) => root.querySelector(`#draft-${name}`).value.trim()
  return [
    muted(t('improvements.draftNote')),
    root,
    el(
      'div',
      { class: 'actions' },
      button('draft-save', t('improvements.draft'), () =>
        draft(id, {
          environment: read('environment'),
          providers: read('providers'),
          limit: read('limit'),
          attemptLimit: read('attempt-limit'),
          until: read('until')
        })
      ),
      button('draft-cancel', t('cancel'), stopDrafting)
    )
  ]
}

function findingSection(finding, context) {
  const { t, has, reasonText, drafting, startDrafting } = context
  const { id, patternId, contrast, isConfirmed, tasks, outcomes, confounders, reasons } = finding
  const responseName = (token) =>
    has(`improvements.response.${token}`) ? t(`improvements.response.${token}`) : token
  const withLabel =
    contrast?.kind === 'intervention'
      ? t('improvements.withResponse', { response: responseName(contrast.taken) })
      : t('improvements.with')
  const withoutLabel =
    contrast?.kind === 'intervention'
      ? t('improvements.withoutResponse', { response: responseName(contrast.instead) })
      : t('improvements.without')
  const name = patternName(context, patternId)
  return el(
    'section',
    { 'aria-label': name },
    el('h3', {}, name),
    el(
      'p',
      {},
      el('strong', {}, isConfirmed ? t('improvements.confirmed') : t('improvements.observed'))
    ),
    el(
      'p',
      {},
      t('improvements.seen', {
        present: String(tasks.present),
        known: String(tasks.present + tasks.absent),
        unknown: String(tasks.unknown)
      })
    ),
    list([...new Set(reasons.map(reasonText))]),
    facts([
      [withLabel, outcomeText(outcomes.present, context)],
      [withoutLabel, outcomeText(outcomes.absent, context)],
      [t('taskClass'), taskName(context, finding.taskClass)],
      [t('risk'), riskName(context, finding.risk)],
      confounders.length > 0 && [
        t('improvements.confounders'),
        confounders
          .map((key) =>
            has(`improvements.differs.${key}`) ? t(`improvements.differs.${key}`) : key
          )
          .join(', ')
      ],
      [t('improvements.for'), runLinks(`for:${id}`, finding.supporting, context)],
      [t('improvements.against'), runLinks(`against:${id}`, finding.contrary, context)]
    ]),
    muted(t('improvements.notProven')),
    isConfirmed && drafting === id ? draftForm(finding, context) : null,
    isConfirmed && drafting !== id
      ? button(`draft:${id}`, t('improvements.draft'), () => startDrafting(id))
      : null
  )
}

export function pageButtons(name, { hasPrevious, nextCursor }, { t, turnPage }) {
  return hasPrevious || nextCursor
    ? el(
        'div',
        { class: 'actions' },
        hasPrevious ? button(`${name}:previous`, t('previous'), () => turnPage(name, null)) : null,
        nextCursor ? button(`${name}:next`, t('next'), () => turnPage(name, nextCursor)) : null
      )
    : null
}

function proposalSection({ proposals, ...page }, context) {
  const { t, values, open } = context
  return el(
    'section',
    { 'aria-label': t('improvements.changes') },
    el('h2', {}, t('improvements.changes')),
    muted(t('improvements.changesNote')),
    proposals.length === 0
      ? el('p', {}, t('improvements.noChanges'))
      : table(
          t('improvements.changes'),
          [
            t('improvements.change'),
            t('improvements.author'),
            t('improvements.state'),
            t('improvements.drafted')
          ],
          proposals.map(({ status, createdAt, ...change }) => [
            button(
              `proposal:${change.id}`,
              changeName(change, context),
              () => open(change.id),
              'link'
            ),
            change.isByAgent ? t('improvements.byAgentShort') : 'Quirky',
            t(`improvements.status.${status}`),
            values.time(createdAt)
          ])
        ),
    pageButtons('changes', page, context)
  )
}

function familiesSection(data, { t, recordFamily, withdrawFamily }) {
  if (!data.families || !recordFamily) {
    return null
  }
  const root = field('family-issues', t('improvements.familyIssues'))
  const readKeys = () =>
    root
      .querySelector('#family-issues')
      .value.split(/[\s,]+/)
      .map((key) => key.trim())
      .filter((key) => key !== '')
  return el(
    'section',
    { 'aria-label': t('improvements.families') },
    el('h2', {}, t('improvements.families')),
    muted(t('improvements.familiesNote')),
    data.families.length === 0
      ? el('p', {}, t('improvements.familiesNone'))
      : list(
          data.families.map(({ familyId, issueKeys }) =>
            el(
              'div',
              { class: 'actions' },
              el('span', {}, issueKeys.join(', ')),
              button(`family-withdraw:${familyId}`, t('improvements.withdrawFamily'), () =>
                withdrawFamily(familyId)
              )
            )
          )
        ),
    root,
    el(
      'div',
      { class: 'actions' },
      button('family-record', t('improvements.recordFamily'), () => recordFamily(readKeys()))
    )
  )
}

export function findingsPage(data, changes, context) {
  const { t } = context
  return [
    el(
      'section',
      { 'aria-label': t('improvements.tab') },
      el('h1', { tabindex: -1, 'data-focus': 'heading' }, t('improvements.tab')),
      muted(t('improvements.note')),
      lookSection(data, context)
    ),
    el(
      'section',
      { 'aria-label': t('improvements.findings') },
      el('h2', {}, t('improvements.findings')),
      data.findings.length === 0
        ? el('p', {}, data.last ? t('improvements.noneFound') : t('improvements.notLooked'))
        : data.findings.map((finding) => findingSection(finding, context)),
      pageButtons('findings', data, context)
    ),
    familiesSection(data, context),
    proposalSection(changes, context)
  ]
}

export function improvementCounts({ findings, confirmed, proposals }, { t }) {
  return [
    el(
      'section',
      { 'aria-label': t('improvements.tab') },
      el('h2', {}, t('improvements.tab')),
      facts([
        [t('improvements.findings'), String(findings)],
        [t('improvements.confirmed'), String(confirmed)],
        [t('improvements.changes'), String(proposals)]
      ]),
      muted(t('improvements.onDesktop'))
    )
  ]
}
