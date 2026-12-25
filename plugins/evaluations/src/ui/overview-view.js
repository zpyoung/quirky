import { el, facts, table } from './element.js'
import { outcomesInOverview } from './outcome-report-view.js'

const PURPOSES = {
  delivery: { group: 'delivery' },
  unlabelled: { group: 'unlabelled' },
  experiments: { group: 'experiment' }
}

/** Kept apart from the results so that a background refresh never closes an open menu. */
export function filterFields({ t, values, filter, onChange }) {
  const fields = new Map()
  const root = el('section', { class: 'fields', 'aria-label': t('filters') })
  for (const name of ['pipeline', 'revision', 'status', 'started', 'purpose']) {
    const id = `filter-${name}`
    const select = el('select', { id, onchange: () => onChange(read()) })
    fields.set(name, select)
    root.append(el('div', {}, el('label', { for: id }, t(name)), select))
  }
  function read() {
    const value = (name) => fields.get(name).value || undefined
    const purpose = value('purpose')
    return {
      pipelineId: value('pipeline'),
      definitionKey: value('revision'),
      status: value('status'),
      period: value('started'),
      purpose: purpose
        ? (PURPOSES[purpose] ?? { experiment: purpose.slice('experiment:'.length) })
        : undefined
    }
  }
  function offer(name, options, selected = '') {
    const select = fields.get(name)
    const wanted = JSON.stringify(options)
    if (select.dataset.options !== wanted) {
      select.dataset.options = wanted
      select.replaceChildren(...options.map(([value, text]) => el('option', { value }, text)))
    }
    if (select.value !== selected) {
      select.value = selected
    }
  }
  function update(choices, current) {
    const { purpose } = current
    offer(
      'pipeline',
      [['', t('all')], ...choices.pipelines.map(({ id, name }) => [id, name])],
      current.pipelineId
    )
    offer(
      'revision',
      [
        ['', t('all')],
        ...choices.definitions
          .filter(({ pipelineId }) => !current.pipelineId || pipelineId === current.pipelineId)
          .map((definition) => [
            definition.key,
            `${definition.pipelineName} ${values.revision(definition)}`
          ])
      ],
      current.definitionKey
    )
    offer(
      'status',
      [
        ['', t('all')],
        ...['running', 'completed', 'stopped'].map((status) => [status, values.status(status)])
      ],
      current.status
    )
    offer(
      'started',
      [
        ['', t('anyTime')],
        ...['day', 'week', 'month', 'quarter'].map((period) => [period, t(`period.${period}`)])
      ],
      current.period
    )
    offer(
      'purpose',
      [
        ['', t('exceptExperiments')],
        ['delivery', t('delivery')],
        ['unlabelled', t('unlabelled')],
        ['experiments', t('experiments')],
        ...choices.experiments.map((name) => [
          `experiment:${name}`,
          values.purpose({ group: 'experiment', name })
        ])
      ],
      purpose?.experiment === undefined
        ? purpose?.group === 'experiment'
          ? 'experiments'
          : purpose?.group
        : `experiment:${purpose.experiment}`
    )
  }
  update({ pipelines: [], definitions: [], experiments: [] }, filter)
  return { root, update }
}

function interventions({ interventions: { count, uncounted }, runs }, t) {
  if (runs > 0 && count === 0 && uncounted === runs) {
    return t('unknown')
  }
  return uncounted > 0 ? t('atLeast', { count }) : String(count)
}

function completion({ completed, stopped }, t, language) {
  const ended = completed + stopped
  return ended === 0
    ? t('noneEnded')
    : new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 0 }).format(
        completed / ended
      )
}

function measuresList(measures, { t, values, language }) {
  const { duration, cost } = measures
  const measure = (name, value, ...notes) =>
    el(
      'div',
      {},
      el('dt', {}, name),
      el('dd', { class: 'value' }, value),
      notes.filter(Boolean).map((note) => el('dd', { class: 'muted' }, note))
    )
  return el(
    'dl',
    { class: 'measures' },
    measure(
      t('runs'),
      String(measures.runs),
      t('statusCounts', {
        completed: measures.completed,
        running: measures.running,
        stopped: measures.stopped
      })
    ),
    measure(
      t('completion'),
      completion(measures, t, language),
      t('completionNote', {
        completed: measures.completed,
        ended: measures.completed + measures.stopped
      })
    ),
    measure(
      t('interventions'),
      interventions(measures, t),
      t('interventionsNote'),
      measures.interventions.uncounted > 0 &&
        t('interventionsMissing', { count: measures.interventions.uncounted })
    ),
    measure(
      t('medianDuration'),
      values.duration(duration.medianMs),
      t('measured', { count: duration.measured }),
      duration.unmeasured > 0 && t('unmeasured', { count: duration.unmeasured })
    ),
    measure(
      t('cost'),
      values.total(cost),
      cost.priced > 0 && t(`quality.${cost.quality}`),
      t('priced', { priced: cost.priced, runs: measures.runs })
    )
  )
}

function purposeCounts({ delivery, unlabelled, experiments }, { t, values }) {
  return facts([
    [t('delivery'), String(delivery)],
    [t('unlabelled'), String(unlabelled)],
    ...experiments.map(({ name, count }) => [
      values.purpose({ group: 'experiment', name }),
      String(count)
    ])
  ])
}

export function overviewResults(data, { t, values, language, openRun, openOutcomes, showMore }) {
  if (data.observedRuns === 0) {
    return [el('p', { class: 'muted' }, t('noRuns'))]
  }
  const { observation, purposes, measures, byDefinition, matchingDefinitions } = data
  const { runs, matching, canShowMore } = data
  const partOf = (shown, count) =>
    shown < count ? el('p', { class: 'muted' }, t('useFilters', { shown, count })) : null
  const notices = [
    observation.listing && t('stillListing'),
    observation.unresolvedRuns > 0 && t('unresolved', { count: observation.unresolvedRuns })
  ].filter(Boolean)
  return [
    ...notices.map((text) => el('p', { class: 'muted' }, text)),
    el(
      'section',
      { 'aria-label': t('execution') },
      el('h2', {}, t('execution')),
      measuresList(measures, { t, values, language }),
      el('p', { class: 'muted' }, t('qualityNote'))
    ),
    outcomesInOverview(data, { t, values, openOutcomes }),
    el(
      'section',
      { 'aria-label': t('purposes') },
      el('h2', {}, t('purposes')),
      purposeCounts(purposes, { t, values }),
      el('p', { class: 'muted' }, t('purposeNote'))
    ),
    el(
      'section',
      {},
      el('h2', {}, t('byRevision')),
      table(
        t('byRevision'),
        [
          'pipeline',
          'revision',
          'runs',
          'completion',
          'interventions',
          'medianDuration',
          'cost'
        ].map((key) => t(key)),
        byDefinition.map((definition) => [
          definition.pipelineName,
          values.revision(definition),
          String(definition.measures.runs),
          completion(definition.measures, t, language),
          interventions(definition.measures, t),
          values.duration(definition.measures.duration.medianMs),
          values.totalWithQuality(definition.measures.cost)
        ])
      ),
      partOf(byDefinition.length, matchingDefinitions)
    ),
    el(
      'section',
      {},
      el('h2', {}, t('observedRuns')),
      matching === 0
        ? el('p', { class: 'muted' }, t('noMatches'))
        : table(
            t('observedRuns'),
            ['pipeline', 'status', 'revision', 'purpose', 'started', 'duration', 'cost'].map(
              (key) => t(key)
            ),
            runs.map((run) => [
              el(
                'button',
                {
                  type: 'button',
                  class: 'link',
                  'data-focus': `run:${run.runId}`,
                  'aria-label': t('openRun', { pipeline: run.pipelineName, run: run.runId }),
                  onclick: () => openRun(run.runId)
                },
                run.pipelineName
              ),
              values.status(run.status),
              values.revision(run.definition),
              values.purpose(run.purpose),
              values.time(run.startedAt),
              run.status === 'running' ? t('status.running') : values.duration(run.durationMs),
              values.cost(run.cost)
            ])
          ),
      canShowMore
        ? el(
            'button',
            { type: 'button', 'data-focus': 'more', onclick: showMore },
            t('showMore', { shown: runs.length, count: matching })
          )
        : partOf(runs.length, matching)
    )
  ].filter(Boolean)
}
