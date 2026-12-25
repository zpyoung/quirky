import { el, facts, table } from './element.js'

const identifier = (value) => el('span', { class: 'identifier' }, value)

function detailNotice(run, t) {
  if (run.detailState === 'pending') {
    return run.detailRevision === null ? t('detailPending') : t('detailOutdated')
  }
  if (run.detailState !== 'loaded') {
    const outdated = run.detailRevision !== null && run.detailRevision < run.revision
    return [t(`detail.${run.detailState}`), outdated && t('detailOutdated')]
      .filter(Boolean)
      .join(' ')
  }
  return run.detailTruncated ? t('detailTruncated') : null
}

function stageSection(stage, { t, values }) {
  const attempt = ({ attempt, round }) =>
    t('attemptRound', { attempt: attempt ?? t('unknown'), round: round ?? t('unknown') })
  const part = (name, headings, records, cells) =>
    records.length === 0
      ? null
      : table(`${stage.name}: ${name}`, headings, records.map(cells), name)
  return el(
    'section',
    { class: 'stage', 'aria-label': stage.name },
    el('h3', {}, stage.name),
    facts([
      [t('status'), stage.status],
      [t('attempts'), String(stage.attempts)],
      [t('rounds'), String(stage.round)],
      [t('started'), stage.openedAt ? values.time(stage.openedAt) : t('notStarted')],
      stage.finishedAt && [t('finished'), values.time(stage.finishedAt)],
      [t('cost'), values.cost(stage.cost)]
    ]),
    stage.mayBeTruncated ? el('p', { class: 'muted' }, t('stageTruncated')) : null,
    part(
      t('sessions'),
      [t('role'), t('agent'), t('model'), t('attempt'), t('outcome'), t('started'), t('cost')],
      stage.sessions,
      (session) => [
        session.role,
        session.agent,
        session.model ?? t('unknown'),
        attempt(session),
        session.outcome,
        values.time(session.startedAt),
        values.cost(session.cost)
      ]
    ),
    part(
      t('checks'),
      [t('member'), t('outcome'), t('attempt'), t('diagnostic')],
      stage.checks,
      (check) => [
        check.memberKey,
        check.outcome,
        attempt(check),
        el('span', { class: 'prose' }, check.diagnostic)
      ]
    ),
    part(
      t('decisions'),
      [t('decision'), t('outcome'), t('settledBy'), t('time')],
      stage.decisions,
      (decision) => [
        decision.kind,
        decision.optionId ? `${decision.state}: ${decision.optionId}` : decision.state,
        values.person(decision.by) ?? t('unknown'),
        values.time(decision.at)
      ]
    )
  )
}

export function runResults(data, { t, values, projectLabel, back, openRun, makeCase }) {
  const backButton = el(
    'button',
    { type: 'button', 'data-focus': 'back', onclick: back },
    t('backToOverview')
  )
  const { run } = data
  if (!run) {
    return [el('div', { class: 'actions' }, backButton), el('p', {}, t('runNotStored'))]
  }
  const runLink = (runId) =>
    el(
      'button',
      {
        type: 'button',
        class: 'link identifier',
        'data-focus': `run:${runId}`,
        onclick: () => openRun(runId)
      },
      runId
    )
  const notice = detailNotice(run, t)
  const { parentRunId, parentAttempt } = run
  return [
    el(
      'div',
      { class: 'actions' },
      backButton,
      makeCase
        ? el(
            'button',
            { type: 'button', 'data-focus': 'make-case', onclick: makeCase },
            t('makeCase')
          )
        : null
    ),
    el('h1', { tabindex: -1, 'data-focus': 'heading' }, run.pipelineName),
    facts([
      [t('status'), values.status(run.status)],
      [t('purpose'), values.purpose(run.purpose)],
      parentRunId && [
        t('parentRun'),
        el(
          'span',
          {},
          data.parentObserved ? runLink(parentRunId) : identifier(parentRunId),
          parentAttempt
            ? ` ${t('parentAttempt', { stage: parentAttempt.stageId, attempt: parentAttempt.attempt })}`
            : ''
        )
      ],
      data.childRunIds.length > 0 && [
        t('childRuns'),
        el(
          'ul',
          {},
          data.childRunIds.map((runId) => el('li', {}, runLink(runId)))
        )
      ],
      [t('revision'), String(run.definition.revision)],
      [t('digest'), identifier(run.definition.digest)],
      [t('started'), values.time(run.startedAt)],
      run.finishedAt && [t('finished'), values.time(run.finishedAt)],
      run.finishedAt && [t('duration'), values.duration(run.durationMs)],
      [t('cost'), values.cost(run.cost)],
      // Version 1 also reports a run without any usage as complete.
      [
        t('coverage'),
        run.cost.quality === 'unavailable' ? t('unknown') : t(`coverage.${run.coverage}`)
      ]
    ]),
    el(
      'section',
      { 'aria-label': t('originalRun') },
      el('h2', {}, t('originalRun')),
      facts([
        [t('project'), projectLabel],
        [t('runId'), identifier(run.runId)],
        [t(run.oneOff ? 'oneOffScope' : 'workstream'), identifier(run.scopeId)]
      ]),
      el('p', { class: 'muted' }, t('originalRunNote'))
    ),
    notice ? el('p', { class: 'muted' }, notice) : null,
    ...data.stages.map((stage) => stageSection(stage, { t, values }))
  ].filter(Boolean)
}
