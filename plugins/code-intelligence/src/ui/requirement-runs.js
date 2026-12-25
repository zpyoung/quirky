import {
  attemptsText,
  findingText,
  limitsText,
  occurrenceText,
  otherRuns,
  reproductionText,
  retryText,
  ruleText,
  unknownTexts,
  unseenText
} from './drift-wording.js'
import { element } from './panel-element.js'
import { placeText } from './requirement-wording.js'

/** What recorded runs show about the requirement behind a row, apart from what a review said. */
export function createRunsBlock({ t, button, act }) {
  const line = (text) => element('div', {}, text)
  const listed = (texts) => (texts.length > 0 ? texts.map(line) : null)

  function findingPart(row, finding) {
    const { id, observed, citations, expected } = finding
    const { run, place } = observed
    const { steps } = expected.rule
    const source = `run-source:${row.id}:${id}`
    const path = `run-path:${row.id}:${id}`
    return element(
      'div',
      {},
      line(findingText(finding, t)),
      line(attemptsText(finding, t)),
      line(occurrenceText(finding, t)),
      element(
        'div',
        { class: 'actions' },
        ...citations.map((citation) =>
          button(t('Show source'), source, () => act.showSource(citation, source), {
            label: t('Show source: {place}', { place: placeText(place) })
          })
        ),
        run.generationId
          ? button(
              t('Show recorded path'),
              path,
              () =>
                act.showRun(
                  {
                    approvalId: run.approvalId,
                    generationId: run.generationId,
                    start: place,
                    name: place.symbol,
                    files: steps ? [steps] : []
                  },
                  path
                ),
              { label: t('Show recorded path of run {run}', { run: run.run }) }
            )
          : null
      )
    )
  }

  function findingParts(row, { counterexamples, counterexamplesOmitted }, { findings }) {
    const shown = findings.filter(({ id }) => counterexamples.includes(id))
    const left = counterexamples.length - shown.length + counterexamplesOmitted
    return {
      shown,
      parts: [
        ...shown.map((finding) => findingPart(row, finding)),
        ...(left > 0 ? [line(t('More of this was left out: {count}', { count: left }))] : [])
      ]
    }
  }

  function otherVersions(entry, openRuns) {
    const others = otherRuns(entry)
    if (others.length === 0) {
      return null
    }
    const { mappingId } = entry.rule
    const isOpen = openRuns.has(mappingId)
    return [
      element(
        'div',
        { class: 'actions' },
        button(
          t('Runs of other versions: {count}', { count: others.length }),
          `other-runs:${mappingId}`,
          () => act.toggleRuns(mappingId),
          { 'aria-expanded': String(isOpen) }
        )
      ),
      ...(isOpen ? others.map(({ text }) => line(text)) : [])
    ]
  }

  function facts(row, entry, answer, { isCompared, openRuns }) {
    const { shown, parts } = findingParts(row, entry, answer)
    const unseen = unseenText(entry, t)
    const limits = limitsText(entry, answer, isCompared, t)
    const retries = [
      ...entry.retries.map((retry) => retryText(retry, t)),
      ...(entry.retriesOmitted > 0
        ? [t('More of this was left out: {count}', { count: entry.retriesOmitted })]
        : [])
    ]
    return [
      ['Rule', [ruleText(entry, t)]],
      ['Observed otherwise', parts.length > 0 ? parts : null],
      ['Nothing seen', unseen && [unseen]],
      ['Tried again', listed(retries)],
      ['Not known', listed(unknownTexts(entry, t))],
      ['To reproduce it', listed([...new Set(shown.map((one) => reproductionText(one, t)))])],
      ['Other versions', otherVersions(entry, openRuns)],
      ['Limits', limits && [limits]]
    ].filter(([, content]) => content)
  }

  /** `row` is what the list shows, and `whole` the requirement that was read for it. */
  return (row, whole, { observed, openRuns }) => {
    const found = whole.evidence ? observed(whole) : null
    if (!found) {
      return null
    }
    const { state, entries, answer } = found
    const title = t('Recorded runs')
    const isCompared = whole.evidence.compared !== null
    return element(
      'div',
      { class: 'runs', role: 'group', 'aria-label': title },
      element('h3', {}, title),
      ...(state === 'ready'
        ? entries.map((entry) =>
            element(
              'dl',
              {},
              ...facts(row, entry, answer, { isCompared, openRuns }).flatMap(([name, parts]) => [
                element('dt', {}, t(name)),
                element('dd', {}, ...parts)
              ])
            )
          )
        : [
            element(
              'p',
              {},
              t(state === 'loading' ? 'Loading…' : "Recorded runs couldn't be compared.")
            )
          ])
    )
  }
}
