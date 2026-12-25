import { button } from './datasets-view.js'
import { el, facts, table } from './element.js'
import { areValid, choice, field, localTime, textOf } from './outcome-fields.js'
import { outcomeValues } from './outcome-report-view.js'
import { pullRequestLink } from './outcomes-view.js'

const ISSUE_FACTS = [
  'follow-up-clear',
  'delivered',
  'checks-passed',
  'checks-failed',
  'review-passed',
  'review-rejected',
  'reopened',
  'reverted',
  'corrective',
  'regression',
  'abandoned'
]
const CHARGES = [
  'referee',
  'reset',
  'verification',
  'other-live',
  'replay',
  'optimization',
  'shadow',
  'validation'
]
const TASKS = ['review', 'bug-fix', 'feature', 'refactor', 'other']
const LEVELS = ['low', 'medium', 'high']
const AMOUNT = '\\d{1,9}(\\.\\d{1,6})?'

function summary({ issue }, { t, values }) {
  const outcome = outcomeValues({ t, values })
  const time = (at) => (at === null ? t('outcomes.notRecorded') : values.time(at))
  return el(
    'section',
    { 'aria-label': t('outcome') },
    el('h1', { tabindex: -1, 'data-focus': 'heading' }, issue.id),
    facts([
      [t('outcome'), outcome.outcome(issue)],
      [t('outcomes.progress'), t(`outcomes.progress.${issue.progress}`)],
      [t('outcomes.deliveredAt'), time(issue.deliveredAt)],
      [t('outcomes.windowEnds'), time(issue.windowEndsAt)],
      [t('outcomes.followedUp'), time(issue.followedUpAt)],
      [t('checks'), t(issue.checks)],
      [t('outcomes.review'), t(issue.review)],
      [
        t('outcomes.problems'),
        issue.problems.length > 0
          ? issue.problems.map((name) => t(`outcomes.fact.${name}`)).join(' · ')
          : t('outcomes.noProblemRecorded')
      ],
      issue.laterProblem && [t('outcomes.laterProblems'), t('outcomes.yes')],
      [t('outcomes.deliveryCost'), values.totalWithQuality(issue.cost)],
      issue.cost.unpriced > 0 && [
        t('outcomes.missing'),
        t('outcomes.missingCharges', { count: issue.cost.unpriced })
      ],
      [t('outcomes.experimentCost'), values.totalWithQuality(issue.experimentCost)],
      issue.later.runs + issue.later.cost.priced + issue.later.cost.unpriced > 0 && [
        t('outcomes.laterWork'),
        `${values.totalWithQuality(issue.later.cost)} · ${issue.later.runs}`
      ],
      [
        t('outcomes.humanMinutes'),
        issue.minutes === null ? t('outcomes.notRecorded') : String(issue.minutes)
      ],
      [t('taskClass'), outcome.label('task', issue.taskClass)],
      [t('risk'), outcome.label('level', issue.risk)]
    ]),
    el('p', { class: 'muted' }, t('outcomes.mergeNote'))
  )
}

function pullRequestSection({ issue, checkpoints, canManage }, { t, values, act }) {
  const checkpointText = ({ day, dueAt, state, checkedAt, result }) => {
    const parts = result
      ? ` (${t('source.pull-request')}: ${t(`outcomes.checked.${result.pullRequest}`)}, ${t('source.issue')}: ${t(`outcomes.checked.${result.issue}`)})`
      : ''
    return `${t('outcomes.day', { day })}: ${t(`outcomes.checkpoint.${state}`, { time: values.time(checkedAt ?? dueAt) })}${parts}`
  }
  const reject = (key) => () =>
    areValid('record-note') &&
    act({
      action: 'settle-pull-request',
      pullRequestKey: key,
      issueKey: issue.key,
      decision: 'rejected',
      note: textOf('record-note')
    })
  return el(
    'section',
    { 'aria-label': t('outcomes.pullRequests') },
    el('h2', {}, t('outcomes.pullRequests')),
    issue.pullRequests.length === 0
      ? el('p', { class: 'muted' }, t('outcomes.noPullRequests'))
      : table(
          t('outcomes.pullRequests'),
          [
            t('source.pull-request'),
            t('status'),
            t('outcomes.mergeSeen'),
            t('checks'),
            t('outcomes.checkpoints'),
            ...(canManage ? [t('decision')] : [])
          ],
          issue.pullRequests.map((pr) => [
            pullRequestLink(pr),
            pr.state ? t(`outcomes.pr.${pr.state}`) : t('unknown'),
            pr.mergedAt === null ? '' : values.time(pr.mergedAt),
            pr.checks ? t(`outcomes.ci.${pr.checks}`) : t('unknown'),
            el(
              'span',
              {},
              checkpoints
                .filter(({ pullRequestKey }) => pullRequestKey === pr.key)
                .map((checkpoint) => el('div', {}, checkpointText(checkpoint)))
            ),
            ...(canManage
              ? [button(`reject:${pr.key}`, t('outcomes.rejectLink'), reject(pr.key))]
              : [])
          ])
        )
  )
}

function runSection({ issue }, { t, values, openRun }) {
  return el(
    'section',
    { 'aria-label': t('runs') },
    el('h2', {}, t('runs')),
    table(
      t('runs'),
      ['source.run', 'status', 'purpose', 'revision', 'started', 'duration', 'cost'].map((key) =>
        t(key)
      ),
      [...issue.runs, ...issue.experimentRuns].map((run) => [
        button(
          `run:${run.runId}`,
          `${run.pipelineName} ${run.runId}`,
          () => openRun(run.runId),
          'link'
        ),
        values.status(run.status),
        run.purpose ?? t('unlabelled'),
        values.revision(run.definition),
        values.time(run.startedAt),
        run.status === 'running' ? t('status.running') : values.duration(run.durationMs),
        values.cost(run.cost)
      ])
    ),
    el(
      'p',
      { class: 'muted' },
      issue.sessions
        .map(({ role, count }) => `${t(`outcomes.session.${role}`)}: ${count}`)
        .join(' · ')
    )
  )
}

function recordSection({ issue }, { t, act, operationId }) {
  const options = (kind, names) => names.map((name) => [name, t(`${kind}.${name}`)])
  const optional = (kind, names) => [['', t('outcomes.unchanged')], ...options(kind, names)]
  const evidence = () => ({
    issueKey: issue.key,
    operationId,
    occurredAt: Math.min(Date.now(), new Date(textOf('record-when')).getTime()),
    note: textOf('record-note')
  })
  const send = (fields, input) => () => {
    if (areValid('record-when', 'record-link', 'record-note', ...fields)) {
      act(input())
    }
  }
  const link = () => textOf('record-link') || null
  return el(
    'section',
    { 'aria-label': t('outcomes.record') },
    el('h2', {}, t('outcomes.record')),
    el('p', { class: 'muted' }, t('outcomes.recordNote')),
    el(
      'div',
      { class: 'fields' },
      field(
        'record-when',
        t('outcomes.when'),
        el('input', {
          type: 'datetime-local',
          required: true,
          value: localTime(),
          max: localTime()
        })
      ),
      field(
        'record-link',
        t('outcomes.evidenceLink'),
        el('input', { type: 'url', maxlength: 2048, placeholder: 'https://' })
      ),
      field(
        'record-note',
        t('outcomes.evidenceNote'),
        el('input', { required: true, maxlength: 500 })
      )
    ),
    el('h3', {}, t('outcomes.whatHappened')),
    el(
      'div',
      { class: 'fields' },
      field(
        'record-fact',
        t('event'),
        choice(options('outcomes.fact', ISSUE_FACTS), ISSUE_FACTS[0])
      )
    ),
    button(
      'record',
      t('outcomes.recordFact'),
      send([], () => ({
        action: 'evidence',
        ...evidence(),
        fact: textOf('record-fact'),
        evidence: link()
      }))
    ),
    el('h3', {}, t('source.pull-request')),
    el(
      'div',
      { class: 'fields' },
      field(
        'record-pr',
        t('outcomes.pullRequestLink'),
        el('input', { type: 'url', required: true, maxlength: 2048, placeholder: 'https://' })
      ),
      field(
        'record-pr-state',
        t('status'),
        choice(
          [
            ['', t('outcomes.unchanged')],
            ['merged', t('outcomes.pr.merged')],
            ['closed', t('outcomes.pr.closed')]
          ],
          ''
        )
      )
    ),
    button(
      'record-pr',
      t('outcomes.linkPullRequest'),
      send(['record-pr'], () => ({
        action: 'pull-request',
        ...evidence(),
        url: textOf('record-pr'),
        fact: textOf('record-pr-state') || null
      }))
    ),
    el('h3', {}, t('outcomes.charge')),
    el(
      'div',
      { class: 'fields' },
      field(
        'record-operation',
        t('outcomes.operationId'),
        el('input', { required: true, maxlength: 200 })
      ),
      field('record-kind', t('purpose'), choice(options('outcomes.charge', CHARGES), 'referee')),
      field(
        'record-amount',
        t('outcomes.amount'),
        el('input', { inputmode: 'decimal', pattern: AMOUNT })
      ),
      field(
        'record-currency',
        t('outcomes.currency'),
        el('input', { required: true, pattern: '[A-Za-z]{3}', value: 'USD' })
      )
    ),
    el('p', { class: 'muted' }, t('outcomes.chargeNote')),
    button(
      'record-charge',
      t('outcomes.addCharge'),
      send(['record-operation', 'record-amount', 'record-currency'], () => {
        const amount = textOf('record-amount') || null
        return {
          action: 'charge',
          ...evidence(),
          operationId: textOf('record-operation'),
          kind: textOf('record-kind'),
          amount,
          currency: amount && textOf('record-currency').toUpperCase(),
          evidence: link()
        }
      })
    ),
    el('h3', {}, t('outcomes.classify')),
    el(
      'div',
      { class: 'fields' },
      field(
        'record-minutes',
        t('outcomes.humanMinutes'),
        el('input', { type: 'number', min: 1, max: 100_000, step: 1 })
      ),
      field('record-task', t('taskClass'), choice(optional('task', TASKS), '')),
      field('record-risk', t('risk'), choice(optional('level', LEVELS), ''))
    ),
    el(
      'div',
      { class: 'actions' },
      button('record-minutes', t('outcomes.addMinutes'), () => {
        const minutes = textOf('record-minutes')
        if (areValid('record-note', 'record-minutes') && minutes) {
          const { issueKey, note } = evidence()
          act({ action: 'minutes', issueKey, operationId, note, minutes: Number(minutes) })
        }
      }),
      button('record-class', t('outcomes.saveClass'), () =>
        act({
          action: 'classify',
          issueKey: issue.key,
          operationId,
          taskClass: textOf('record-task') || null,
          risk: textOf('record-risk') || null
        })
      )
    )
  )
}

function historySection({ issue, records, earlierRecords, links, charges, canManage }, context) {
  const { t, has, values, act } = context
  const evidenceLink = (value) =>
    value && /^https?:/.test(value)
      ? el('a', { href: value, target: '_blank', rel: 'noreferrer' }, t('outcomes.open'))
      : el('span', { class: 'identifier' }, value ?? '')
  const said = ({ source, by }) => by ?? (source === 'manual' ? t('unknown') : source)
  const undo = (id) => () =>
    areValid('record-note') &&
    act({ action: 'retract', observationId: id, note: textOf('record-note') })
  const name = (fact) => {
    const [kind, member] = fact.split(':')
    const key = `outcomes.seen.${kind}`
    return `${has(key) ? t(key) : has(`outcomes.fact.${kind}`) ? t(`outcomes.fact.${kind}`) : kind}${member ? ` ${member}` : ''}`
  }
  const rows = [
    ...records.map((record) => ({
      at: record.occurredAt,
      cells: [
        values.time(record.occurredAt),
        `${record.subject.kind === 'issue' ? '' : `${record.subject.key} · `}${name(record.fact)}: ${record.value}`,
        said(record),
        el('span', { class: 'prose' }, record.note ?? ''),
        evidenceLink(record.evidence),
        ...(canManage
          ? [
              record.retracted
                ? t('outcomes.retracted', {
                    by: values.person(record.retracted.by),
                    note: record.retracted.note
                  })
                : button(`undo:${record.id}`, t('outcomes.retract'), undo(record.id))
            ]
          : [])
      ]
    })),
    ...links.map((link) => ({
      at: link.at,
      cells: [
        values.time(link.at),
        `${link.from} → ${link.to}: ${t(`outcomes.link.${link.state}`)}`,
        said(link),
        el('span', { class: 'prose' }, link.note ?? ''),
        evidenceLink(link.evidence),
        ...(canManage ? [''] : [])
      ]
    })),
    ...charges.map((charge) => ({
      at: charge.recordedAt,
      cells: [
        values.time(charge.recordedAt),
        `${t(`outcomes.charge.${charge.kind}`)} ${charge.operationId}: ${
          charge.micros === null ? t('outcomes.amountMissing') : values.total({ totals: [charge] })
        }`,
        said(charge),
        el('span', { class: 'prose' }, charge.note ?? ''),
        evidenceLink(charge.evidence),
        ...(canManage ? [''] : [])
      ]
    }))
  ]
    .toReversed()
    .sort((a, b) => b.at - a.at)
  return el(
    'section',
    { 'aria-label': t('history') },
    el('h2', {}, t('history')),
    el('p', { class: 'muted' }, t('outcomes.historyNote')),
    earlierRecords > 0
      ? el('p', { class: 'muted' }, t('earlierEvents', { count: earlierRecords }))
      : null,
    table(
      `${t('history')} ${issue.id}`,
      [
        t('time'),
        t('event'),
        t('by'),
        t('note'),
        t('outcomes.evidence'),
        ...(canManage ? [t('outcomes.correct')] : [])
      ],
      rows.map(({ cells }) => cells)
    )
  )
}

export function issueOutcomeResults(data, context) {
  const { t, back } = context
  const backButton = el('div', { class: 'actions' }, button('back', t('outcomes.back'), back))
  if (!data.issue) {
    return [backButton, el('p', { class: 'muted' }, t('outcomes.issueGone'))]
  }
  return [
    backButton,
    summary(data, context),
    pullRequestSection(data, context),
    runSection(data, context),
    data.canManage
      ? recordSection(data, context)
      : el('p', { class: 'muted' }, t('outcomes.manageOnDesktop')),
    historySection(data, context)
  ]
}
