import { button } from './datasets-view.js'
import { el, facts, table } from './element.js'
import {
  areValid,
  checkbox,
  choice,
  field,
  fromMicros,
  isChecked,
  textOf,
  toMicros
} from './outcome-fields.js'
import { outcomeReport, outcomeValues } from './outcome-report-view.js'

const STATES = ['confirmed', 'failed', 'pending', 'unknown']
const AMOUNT = '\\d{1,9}(\\.\\d{1,6})?'
const FIRST_RULE = {
  windowDays: 7,
  requireChecks: true,
  requireReview: true,
  qualityBar: null,
  laborRate: null,
  allocateExperiments: false
}

export function pullRequestLink({ key, url, title }) {
  const name = key.replace(/^\w+:/, '')
  return el(
    'span',
    {},
    url ? el('a', { href: url, target: '_blank', rel: 'noreferrer' }, name) : name,
    title ? ` ${title}` : null
  )
}

function ruleFacts({ version, rule, by, at }, { t, values }) {
  const yes = (value) => t(value ? 'outcomes.yes' : 'outcomes.no')
  return facts([
    [t('outcomes.version'), `${version} · ${by} · ${values.time(at)}`],
    [t('outcomes.window'), t('outcomes.days', { days: rule.windowDays })],
    [t('outcomes.requireChecks'), yes(rule.requireChecks)],
    [t('outcomes.requireReview'), yes(rule.requireReview)],
    [t('outcomes.qualityBar'), rule.qualityBar === null ? t('none') : `${rule.qualityBar}%`],
    [
      t('outcomes.laborRate'),
      rule.laborRate
        ? values.total({
            totals: [{ currency: rule.laborRate.currency, micros: rule.laborRate.microsPerHour }]
          })
        : t('none')
    ],
    [t('outcomes.allocate'), yes(rule.allocateExperiments)]
  ])
}

function ruleForm(current, { t, act }) {
  const rule = current?.rule ?? FIRST_RULE
  const save = () => {
    if (!areValid('rule-bar', 'rule-currency', 'rule-rate')) {
      return
    }
    const bar = textOf('rule-bar')
    const rate = textOf('rule-rate')
    act({
      action: 'rule',
      after: current?.version ?? 0,
      rule: {
        windowDays: Number(textOf('rule-window')),
        requireChecks: isChecked('rule-checks'),
        requireReview: isChecked('rule-review'),
        qualityBar: bar === '' ? null : Number(bar),
        laborRate: rate
          ? {
              currency: textOf('rule-currency').toUpperCase() || 'USD',
              microsPerHour: toMicros(rate)
            }
          : null,
        allocateExperiments: isChecked('rule-allocate')
      }
    })
  }
  return [
    el(
      'div',
      { class: 'fields' },
      field(
        'rule-window',
        t('outcomes.window'),
        choice(
          [7, 30].map((days) => [String(days), t('outcomes.days', { days })]),
          String(rule.windowDays)
        )
      ),
      field(
        'rule-bar',
        t('outcomes.qualityBarField'),
        el('input', { type: 'number', min: 1, max: 100, step: 1, value: rule.qualityBar })
      ),
      field(
        'rule-rate',
        t('outcomes.laborRateField'),
        el('input', {
          inputmode: 'decimal',
          pattern: AMOUNT,
          value: rule.laborRate ? fromMicros(rule.laborRate.microsPerHour) : null
        })
      ),
      field(
        'rule-currency',
        t('outcomes.currency'),
        el('input', { pattern: '[A-Za-z]{3}', value: rule.laborRate?.currency ?? 'USD' })
      )
    ),
    checkbox('rule-checks', t('outcomes.requireChecks'), rule.requireChecks),
    checkbox('rule-review', t('outcomes.requireReview'), rule.requireReview),
    checkbox('rule-allocate', t('outcomes.allocate'), rule.allocateExperiments),
    el(
      'div',
      { class: 'actions' },
      button('rule', t(current ? 'outcomes.saveRule' : 'outcomes.start'), save)
    )
  ]
}

function ruleSection({ rules, tracking, canManage }, context) {
  const { t, act } = context
  const [current, ...earlier] = rules
  return el(
    'section',
    { 'aria-label': t('outcomes.rule') },
    el('h2', {}, t('outcomes.rule')),
    el('p', { class: 'muted' }, t('outcomes.ruleNote')),
    current && !canManage ? ruleFacts(current, context) : null,
    canManage
      ? ruleForm(current, context)
      : el('p', { class: 'muted' }, t('outcomes.manageOnDesktop')),
    earlier.length > 0
      ? el(
          'details',
          {},
          el('summary', {}, t('outcomes.earlierRules')),
          earlier.map((rule) => ruleFacts(rule, context))
        )
      : null,
    current && canManage
      ? el(
          'div',
          { class: 'actions' },
          tracking.on
            ? button('tracking', t('outcomes.pause'), () => act({ action: 'track', on: false }))
            : button('tracking', t('outcomes.resume'), () => act({ action: 'track', on: true })),
          el('span', { class: 'muted' }, t(tracking.on ? 'outcomes.onNote' : 'outcomes.pausedNote'))
        )
      : null
  )
}

function sourcesSection({ tracking }, { t }) {
  const list = (names) => el('ul', {}, names)
  const automatic = [
    t('outcomes.auto.runs'),
    `${t('outcomes.auto.runRecords')} ${t(`outcomes.source.${tracking.runRecords}`)}`,
    t('outcomes.auto.pullRequests'),
    `${t('outcomes.auto.issues')} ${t(`outcomes.source.${tracking.issueRecords}`)}`
  ]
  const byHand = ['reviews', 'corrective', 'otherTrackers', 'production', 'charges'].map((name) =>
    t(`outcomes.manual.${name}`)
  )
  return el(
    'section',
    { 'aria-label': t('outcomes.sources') },
    el('h2', {}, t('outcomes.sources')),
    el('h3', {}, t('outcomes.automatic')),
    list(automatic.map((text) => el('li', {}, text))),
    el('h3', {}, t('outcomes.byHand')),
    list(byHand.map((text) => el('li', {}, text)))
  )
}

function periodFields({ from, to }, { t, setPeriod }) {
  const day = (value) => el('input', { type: 'date', value })
  return [
    el(
      'div',
      { class: 'fields' },
      field('cohort-from', t('outcomes.from'), day(from)),
      field('cohort-to', t('outcomes.to'), day(to))
    ),
    el(
      'div',
      { class: 'actions' },
      button('cohort', t('outcomes.apply'), () => {
        if (areValid('cohort-from', 'cohort-to')) {
          setPeriod(textOf('cohort-from'), textOf('cohort-to'))
        }
      })
    ),
    el('p', { class: 'muted' }, t('outcomes.cohortNote'))
  ]
}

function issueSection(data, context) {
  const { t, values, state, openIssue, setState, page } = context
  const outcome = outcomeValues({ t, values })
  const { issues, matching, offset, pageSize } = data
  const last = Math.min(matching, offset + pageSize)
  return el(
    'section',
    { 'aria-label': t('outcomes.issues') },
    el('h2', {}, t('outcomes.issues')),
    el(
      'div',
      { class: 'fields' },
      field(
        'issue-state',
        t('outcome'),
        choice(
          [['', t('all')], ...STATES.map((name) => [name, t(`outcomes.state.${name}`)])],
          state,
          { onchange: () => setState(textOf('issue-state')) }
        )
      )
    ),
    issues.length === 0
      ? el('p', { class: 'muted' }, t('outcomes.noIssues'))
      : table(
          t('outcomes.issues'),
          [
            t('source.issue'),
            t('outcome'),
            t('outcomes.progress'),
            t('attempts'),
            t('outcomes.deliveredAt'),
            t('outcomes.windowEnds'),
            t('taskClass'),
            t('risk')
          ],
          issues.map((issue) => [
            button(`issue:${issue.key}`, issue.id, () => openIssue(issue.key), 'link'),
            outcome.outcome(issue),
            t(`outcomes.progress.${issue.progress}`),
            String(issue.attempts),
            issue.deliveredAt === null ? '' : values.time(issue.deliveredAt),
            issue.windowEndsAt === null ? '' : values.time(issue.windowEndsAt),
            outcome.label('task', issue.taskClass),
            outcome.label('level', issue.risk)
          ])
        ),
    matching > pageSize
      ? el(
          'div',
          { class: 'actions' },
          el(
            'span',
            { class: 'muted' },
            t('shownRange', { from: offset + 1, to: last, count: matching })
          ),
          offset > 0 ? button('previous', t('previous'), () => page(offset - pageSize)) : null,
          last < matching ? button('next', t('next'), () => page(offset + pageSize)) : null
        )
      : null
  )
}

function shownOf(shown, count, t) {
  return shown < count
    ? el('p', { class: 'muted' }, t('outcomes.groupsShown', { shown, count }))
    : null
}

function linkSection(data, { t, values, act, openRun }) {
  const { unsettled, unlinkedRuns, canManage } = data
  if (unsettled.length + unlinkedRuns.length === 0) {
    return null
  }
  const settle = (link, decision) => () =>
    areValid('link-note') &&
    act({
      action: 'settle-pull-request',
      pullRequestKey: link.pullRequestKey,
      issueKey: link.issueKey,
      decision,
      note: textOf('link-note')
    })
  const linkRun = (runId) => () =>
    areValid('link-issue', 'link-note') &&
    act({ action: 'link-run', runId, issue: textOf('link-issue'), note: textOf('link-note') })
  return el(
    'section',
    { 'aria-label': t('outcomes.toSettle') },
    el('h2', {}, t('outcomes.toSettle')),
    el('p', { class: 'muted' }, t('outcomes.toSettleNote')),
    canManage
      ? el(
          'div',
          { class: 'fields' },
          field('link-note', t('outcomes.why'), el('input', { required: true, maxlength: 500 })),
          unlinkedRuns.length > 0
            ? field(
                'link-issue',
                t('outcomes.issueForRun'),
                el('input', { required: true, maxlength: 256 })
              )
            : null
        )
      : el('p', { class: 'muted' }, t('outcomes.manageOnDesktop')),
    unsettled.length > 0
      ? table(
          t('outcomes.unsettled'),
          [t('source.pull-request'), t('source.issue'), ...(canManage ? [t('decision')] : [])],
          unsettled.map((link) => [
            pullRequestLink({ key: link.pullRequestKey, url: link.evidence, title: null }),
            link.issueId,
            ...(canManage
              ? [
                  el(
                    'span',
                    { class: 'actions' },
                    button(
                      `confirm:${link.pullRequestKey}:${link.issueKey}`,
                      t('outcomes.confirmLink'),
                      settle(link, 'confirmed')
                    ),
                    button(
                      `reject:${link.pullRequestKey}:${link.issueKey}`,
                      t('outcomes.rejectLink'),
                      settle(link, 'rejected')
                    )
                  )
                ]
              : [])
          ])
        )
      : null,
    shownOf(unsettled.length, data.unsettledCount, t),
    unlinkedRuns.length > 0
      ? table(
          t('outcomes.unlinkedRuns'),
          [
            t('source.run'),
            t('status'),
            t('started'),
            t('cost'),
            ...(canManage ? [t('source.issue')] : [])
          ],
          unlinkedRuns.map((run) => [
            button(
              `run:${run.runId}`,
              `${run.pipelineName} ${run.runId}`,
              () => openRun(run.runId),
              'link'
            ),
            values.status(run.status),
            values.time(run.startedAt),
            values.cost(run.cost),
            ...(canManage
              ? [button(`link:${run.runId}`, t('outcomes.linkRun'), linkRun(run.runId))]
              : [])
          ])
        )
      : null,
    shownOf(unlinkedRuns.length, data.unlinkedCount, t)
  )
}

export function outcomesResults(data, context) {
  const { t, values } = context
  const [current] = data.rules
  return [
    el(
      'section',
      { 'aria-label': t('outcomes.title') },
      el('h1', { tabindex: -1, 'data-focus': 'heading' }, t('outcomes.title')),
      el('p', {}, t('outcomes.intro')),
      current && data.report
        ? [
            data.tracking.on ? null : el('p', { class: 'muted' }, t('outcomes.pausedNote')),
            ...periodFields(context.period, context),
            ...outcomeReport(
              data.report,
              { version: current.version, ...current.rule },
              { t, values }
            ),
            el('div', { class: 'actions' }, button('checks', t('checks.open'), context.openChecks))
          ]
        : null
    ),
    ...(current ? [linkSection(data, context), issueSection(data, context)].filter(Boolean) : []),
    ruleSection(data, context),
    sourcesSection(data, context),
    el(
      'section',
      { 'aria-label': t('loops') },
      el('h2', {}, t('loops')),
      el('p', { class: 'muted' }, t('loops.intro')),
      el('div', { class: 'actions' }, button('loops', t('loops.show'), context.openLoops))
    )
  ]
}
