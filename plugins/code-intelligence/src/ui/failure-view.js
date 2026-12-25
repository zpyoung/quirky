import { changeName } from './change-wording.js'
import {
  checkParts,
  checkTitle,
  coverageLines,
  faultText,
  HYPOTHESIS,
  LINKED,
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
import { objectiveName, placeText as codeText, rowName } from './requirement-wording.js'

const list = (rows) => element('ul', {}, ...rows)
const scenarioKey = ({ objectiveId, scenarioId }) => JSON.stringify([objectiveId, scenarioId])

/** What a failure would do and what to check about it, as lists that read the same on a phone. */
export function createFailureView(root, { t, show, add, showChange, showScenario, close }) {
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

  /** What the owner approved for the code of a check, which is no reason to believe the check. */
  function scenarioRow(id, scenario) {
    const key = scenarioKey(scenario)
    const name = rowName({ is: 'link', ...scenario }, t)
    const open = button(
      name,
      () => showScenario(scenario, () => focusScenario(id, key)),
      t('Show requirement: {name}', { name })
    )
    open.dataset.scenario = key
    return element('li', {}, open, ' ', objectiveName(scenario.objectiveId, t))
  }

  const checkNode = (id) => suggested.querySelector(`[data-check="${id}"]`)

  /** Puts the keyboard on a scenario, or on its check when it isn't shown there any more. */
  function focusScenario(id, key) {
    const buttons = [...(checkNode(id)?.querySelectorAll('[data-scenario]') ?? [])]
    const node =
      buttons.find(({ dataset }) => dataset.scenario === key) ??
      checkNode(id)?.querySelector('.name')
    node?.focus()
    return Boolean(node)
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
      element('div', { class: 'approved', hidden: '' }),
      element('span', { class: 'sources' }, ...check.citations.map(source)),
      noteLine(check, notes.get(check.id))
    )
    node.dataset.check = check.id
    return node
  }

  function changeRows({ changes }) {
    return changes.map(({ path, symbol, citation }) => row({ text: symbol ?? path, citation }))
  }

  /** The tree beside this has both sides of each change. */
  function comparedRows({ changes }) {
    return changes.map(({ id, kind, path, symbol }) => {
      const name = `${changeName(kind, t)}: ${codeText({ path, symbol })}`
      const label = t('Show change: {name}', { name })
      return element(
        'li',
        {},
        name,
        ' ',
        button(t('Show change'), () => showChange(id), label)
      )
    })
  }

  const leftOut = (count) =>
    count > 0 ? [element('p', {}, t('More of this was left out: {count}', { count }))] : []

  function changedParts(changed, isCompared) {
    const { changes, omitted, partial } = changed
    if (changes.length === 0 && !partial) {
      return []
    }
    return [
      element(
        'h3',
        {},
        t(isCompared ? 'Changed in this comparison' : 'Changed since the indexed baseline')
      ),
      ...(changes.length > 0
        ? [list(isCompared ? comparedRows(changed) : changeRows(changed))]
        : []),
      ...leftOut(omitted),
      ...(partial ? [element('p', {}, t('Part of the code couldn’t be compared.'))] : [])
    ]
  }

  function checksOf({ proposals, omitted, coverage, changed, isCompared }, { notes, isBeside }) {
    const tests = coverage.tests.map(({ path, symbol }) => (symbol ? `${path} ${symbol}` : path))
    return [
      ...(changed && isBeside ? changedParts(changed, isCompared) : []),
      element('h3', {}, t('Suggested checks')),
      element('p', { class: 'hint' }, t(HYPOTHESIS)),
      element('p', { class: 'hint linked', hidden: '' }),
      list([...coverageLines(coverage, t), ...tests].map((text) => element('li', {}, text))),
      list(proposals.map((check) => checkRow(check, notes))),
      ...leftOut(omitted)
    ]
  }

  /** Changes only the lines about approval, and keeps the keyboard where it was. */
  function showScenarios({ checks, scenarios }) {
    const hint = suggested.querySelector('.linked')
    hint.hidden = Object.keys(scenarios).length === 0
    hint.textContent = hint.hidden ? '' : t(LINKED)
    for (const { id } of checks.proposals) {
      const slot = checkNode(id).querySelector('.approved')
      const held = slot.contains(document.activeElement)
        ? document.activeElement.dataset.scenario
        : null
      const own = scenarios[id] ?? []
      slot.hidden = own.length === 0
      slot.replaceChildren(
        ...(slot.hidden
          ? []
          : [
              element('span', { class: 'about' }, t('Approved for this code')),
              list(own.map((one) => scenarioRow(id, one)))
            ])
      )
      if (held) {
        focusScenario(id, held)
      }
    }
  }

  return {
    clear() {
      root.hidden = true
      root.removeAttribute('aria-busy')
      root.replaceChildren()
      // Nobody can be led back to a check that is gone.
      suggested.replaceChildren()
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
    showChecks({ checks, problem, ...shown }) {
      suggested.replaceChildren(
        ...(checks ? checksOf(checks, shown) : [element('p', {}, problem ?? t('Loading…'))])
      )
      if (checks) {
        showScenarios({ checks, ...shown })
      }
    },
    showScenarios,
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
