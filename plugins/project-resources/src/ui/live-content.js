import { composeResourceView } from '@quirky/plugin-sdk/resource-view-composition'
import { element } from './panel-element.js'

/** Only what the provider says. Anything else is shown as unknown, never as running or done. */
const DELIVERIES = {
  running: 'Running',
  stopped: 'Stopped',
  verified: 'Finished, and every required check passed.',
  unverified: 'Finished, but not every required check passed.'
}
const isCount = (value) => Number.isSafeInteger(value) && value >= 0

export function runContent({ records }, { t }) {
  const summary = records.get('summary') ?? {}
  const stages = [...records.values()].filter(({ stageId }) => typeof stageId === 'string')
  const { delivery, progress, verification } = summary
  const current = stages.find(({ stageId }) => stageId === summary.currentStageId)
  const isWaiting = stages.some(({ pendingDecision }) => Boolean(pendingDecision))
  const facts = [
    typeof current?.name === 'string' ? current.name : null,
    isCount(progress?.done) && isCount(progress.total)
      ? t('{done} of {total} stages done', progress)
      : null,
    isCount(verification?.verified) && isCount(verification.required)
      ? t('{verified} of {required} required checks passed', verification)
      : null
  ].filter(Boolean)
  return [
    element(
      'p',
      { class: 'headline' },
      t(
        Object.hasOwn(DELIVERIES, String(delivery))
          ? DELIVERIES[delivery]
          : "Can't tell how this run is going."
      )
    ),
    facts.length > 0 ? element('p', { class: 'meta' }, facts.join(' · ')) : null,
    isWaiting ? element('p', { class: 'meta' }, t('Waiting for a decision')) : null
  ]
}

function drawNode({ type, props, children = [] }) {
  const inside = () => children.map(drawNode)
  switch (type) {
    case 'stack':
      return element('div', { class: 'stack' }, ...inside())
    case 'columns':
      return element('div', { class: 'columns' }, ...inside())
    case 'section':
      return element('div', { class: 'stack' }, element('h3', {}, props.title), ...inside())
    case 'callout':
      return element('p', { class: 'callout' }, props.text)
    case 'stat':
      return element(
        'div',
        {},
        element('p', { class: 'meta' }, props.label),
        element('p', { class: 'headline' }, props.value),
        props.delta ? element('p', { class: 'meta' }, props.delta) : null
      )
    case 'kv':
      return element(
        'dl',
        {},
        ...props.items.flatMap(({ key, value }) => [
          element('dt', {}, key),
          element('dd', {}, value)
        ])
      )
    case 'table':
      return element(
        'div',
        { class: 'scrolls' },
        element(
          'table',
          {},
          element(
            'thead',
            {},
            element('tr', {}, ...props.columns.map((name) => element('th', { scope: 'col' }, name)))
          ),
          element(
            'tbody',
            {},
            ...props.rows.map((row) =>
              element('tr', {}, ...row.map((text) => element('td', {}, text)))
            )
          )
        )
      )
    default:
      return null
  }
}

/** A reviewed view, as the few passive nodes that the SDK composes it into. */
export function viewContent(view, { t, language }) {
  const { root } = composeResourceView(view, {
    locale: language,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    words: {
      missing: t('Not available'),
      sample: t('Sample'),
      yes: t('Yes'),
      no: t('No'),
      hiddenRows: (count) => t('{count} more rows', { count })
    }
  })
  return [drawNode(root)]
}
