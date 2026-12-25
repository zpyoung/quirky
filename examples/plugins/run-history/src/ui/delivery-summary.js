import { cost, label } from './run-detail.js'

const DELIVERY = {
  running: 'In progress',
  stopped: 'Stopped before it was delivered',
  verified: 'Completed, and every required check passed',
  unverified: 'Completed, but not every required check passed on the final work',
  unknown: 'Can’t tell yet whether this was delivered'
}
const SOURCES = { run: 'Run progress', cost: 'Costs', verification: 'Checks' }
const GAPS = {
  stale: 'may be out of date',
  withheld: 'aren’t shared with this panel',
  missing: 'weren’t recorded',
  unavailable: 'couldn’t be read'
}
const CHECKS = {
  verified: 'passed',
  failed: 'failed',
  stale: 'passed on older work',
  unverified: 'not verified',
  unknown: 'unknown'
}

function checkLine({ name, stageId, attempt, verification }) {
  const { check, state, checks } = verification
  const commits = new Set(checks.map(({ digest }) => digest?.slice(0, 8) ?? 'unknown'))
  return [
    `${name ?? stageId} · ${check} · ${CHECKS[state]}`,
    attempt && `attempt ${attempt}`,
    commits.size > 0 && `tested ${[...commits].join(', ')}`
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Every line of the summary. A gap always gets a line of its own, so nothing reads as complete. */
export function deliveryLines(records) {
  const summary = records.get('summary')
  if (!summary) {
    return []
  }
  const { delivery, progress, verification, sources } = summary
  const stages = [...records.values()].filter((stage) => stage.verification?.check)
  return [
    DELIVERY[delivery],
    progress && `${progress.done} of ${progress.total} stages done`,
    verification?.required > 0 &&
      `${verification.verified} of ${verification.required} required checks passed`,
    ...stages.sort((a, b) => a.ordinal - b.ordinal).map(checkLine),
    summary.cost && cost(summary.cost),
    ...sources.flatMap(({ id, state }) => (GAPS[state] ? [`${SOURCES[id]} ${GAPS[state]}.`] : [])),
    `Read from ${sources
      .filter(({ revision }) => revision !== null)
      .map(({ id, revision }) => `${id} ${revision}`)
      .join(' · ')}`
  ].filter(Boolean)
}

/** Shows only what the host still lets this panel see. Older Pipelines versions have no summary. */
export function showDelivery(section, { phase, view }) {
  const [first, ...rest] = view ? deliveryLines(view.records) : []
  section.hidden = !first
  section.replaceChildren(
    ...(first
      ? [
          label('h2', 'Delivery'),
          label('p', first),
          ...rest.map((line) => label('small', line)),
          ...(phase === 'reconnecting' || view.health.state === 'unreachable'
            ? [label('small', 'This may be out of date.')]
            : [])
        ]
      : [])
  )
}
