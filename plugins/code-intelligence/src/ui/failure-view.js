import {
  checkParts,
  checkTitle,
  coverageLines,
  faultText,
  HYPOTHESIS,
  placeText,
  retryText
} from './check-wording.js'
import {
  CATEGORIES,
  countsText,
  firstRisk,
  recoveryRows,
  stepWords,
  unknownRows
} from './failure-wording.js'
import { element } from './panel-element.js'

const list = (rows) => element('ul', {}, ...rows)

/** What a failure would do and what to check about it, as lists that read the same on a phone. */
export function createFailureView(root, { t, show, add, close }) {
  /** Apart from the rest, so that what is read or focused above it stays as it is. */
  const suggested = element('div', { class: 'checks' })

  const button = (text, click, label = null) =>
    element('button', { type: 'button', class: 'quiet', 'aria-label': label, click }, text)
  const source = (citation) =>
    citation
      ? button(
          placeText(citation),
          () => show(citation),
          t('Show {place}', { place: placeText(citation) })
        )
      : null
  const part = (title, rows) => (rows.length > 0 ? [element('h3', {}, t(title)), list(rows)] : [])
  const row = ({ text, citation = null }) => element('li', {}, text, source(citation))

  function stepRow(step) {
    const node = element(
      'li',
      {},
      element('span', { class: 'name' }, step.name),
      element('span', { class: 'about' }, stepWords(step, t).join(' · ')),
      source(step.citation)
    )
    node.dataset.category = step.category
    return node
  }

  function noteLine(check, state) {
    if (state) {
      return element(
        'span',
        { class: 'about' },
        t(state === 'sent' ? 'Sent from the review notes' : 'In the review notes')
      )
    }
    return button(
      t('Add to review notes'),
      () => add(check),
      t('Add to review notes: {name}', { name: checkTitle(check, t) })
    )
  }

  function checkRow(check, notes) {
    const node = element(
      'li',
      {},
      element('span', { class: 'name', tabindex: '-1' }, checkTitle(check, t)),
      ...checkParts(check, t).flatMap(([title, lines]) => [
        element('span', { class: 'about' }, title),
        list(lines.map((text) => element('li', {}, text)))
      ]),
      element('span', { class: 'sources' }, ...check.citations.map(source)),
      noteLine(check, notes.get(check.id))
    )
    node.dataset.check = check.id
    return node
  }

  function changeRows({ changes }) {
    return changes.map(({ path, symbol, citation }) => row({ text: symbol ?? path, citation }))
  }

  function checksOf({ proposals, omitted, coverage, changed }, notes) {
    const tests = coverage.tests.map(({ path, symbol }) => (symbol ? `${path} ${symbol}` : path))
    return [
      ...(changed ? part('Changed since the indexed baseline', changeRows(changed)) : []),
      element('h3', {}, t('Suggested checks')),
      element('p', { class: 'hint' }, t(HYPOTHESIS)),
      list([...coverageLines(coverage, t), ...tests].map((text) => element('li', {}, text))),
      list(proposals.map((check) => checkRow(check, notes))),
      ...(omitted > 0
        ? [element('p', {}, t('More of this was left out: {count}', { count: omitted }))]
        : [])
    ]
  }

  return {
    clear() {
      root.hidden = true
      root.removeAttribute('aria-busy')
      root.replaceChildren()
    },
    busy(is) {
      if (is) {
        root.setAttribute('aria-busy', 'true')
      } else {
        root.removeAttribute('aria-busy')
      }
    },
    /** Puts the keyboard on a check after its button is gone. */
    focusCheck: (id) => root.querySelector(`[data-check="${id}"] .name`)?.focus(),
    showChecks({ checks, notes, problem }) {
      suggested.replaceChildren(
        ...(checks ? checksOf(checks, notes) : [element('p', {}, problem ?? t('Loading…'))])
      )
    },
    render({ asked, answer, steps }) {
      const risk = firstRisk({ ...answer, steps }, t)
      const inCategory = (...wanted) =>
        steps.filter(({ category }) => wanted.includes(category)).map(stepRow)
      const { name } = answer.flows[0].failed
      root.hidden = false
      root.replaceChildren(
        element(
          'h2',
          { tabindex: '-1' },
          t('What if {failure}?', { failure: faultText(asked.fault, name, t) })
        ),
        element(
          'p',
          { class: 'hint' },
          t('Read from the source. Nothing was run, stopped or sent to find out.')
        ),
        element('p', { class: 'counts' }, countsText(answer.summary, t)),
        ...part('First risk', risk ? [row(risk)] : []),
        ...part(CATEGORIES.stopped, inCategory('stopped', 'unreachable')),
        ...part(CATEGORIES.independent, inCategory('independent')),
        ...part('Recovery', [
          ...recoveryRows(answer, t).map(row),
          ...answer.retries.map((one) =>
            row({ text: retryText(one, t), citation: one.citations[0] })
          ),
          ...inCategory('recovered')
        ]),
        ...part(CATEGORIES.affected, inCategory('affected')),
        ...part(CATEGORIES.unknown, [...inCategory('unknown'), ...unknownRows(answer, t).map(row)]),
        suggested,
        element('div', { class: 'actions' }, button(t('Close failure'), close))
      )
    }
  }
}
