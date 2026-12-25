import { changeName } from './change-wording.js'
import { element } from './panel-element.js'
import {
  contradictedText,
  otherReviewText,
  reviewText,
  plannedText,
  unresolvedText,
  verifiedText
} from './proof-wording.js'
import { reviewOf } from './requirement-pages.js'
import { linkName, placeText, rowName } from './requirement-wording.js'

const isLinkedTest = ({ kind, status }) =>
  kind === 'test' && status !== 'rejected' && status !== 'proposed'

/** What a review said about the requirement behind a row, apart from where its code is. */
export function createProofBlock({ t, language, button, act }) {
  const line = (text) => element('span', { class: 'about' }, text)

  function changeLines({ id }, { changed, unresolved, changesOmitted }, canShow) {
    const shown = (change, key, ...more) => {
      const name = `${changeName(change.kind, t)}: ${placeText(change)}`
      return element(
        'div',
        {},
        name,
        ' ',
        ...more,
        canShow(change.id)
          ? button(
              t('Show change'),
              `change:${id}:${key}:${change.id}`,
              () => act.showChange(change.id),
              {
                label: t('Show change: {name}', { name })
              }
            )
          : null
      )
    }
    return [
      ...changed.map((change) => shown(change, 'at')),
      ...unresolved.map((change) => shown(change, 'near', line(unresolvedText(change, t)))),
      ...(changesOmitted > 0
        ? [element('div', {}, t('More of this was left out: {count}', { count: changesOmitted }))]
        : [])
    ]
  }

  function reviewLine({ id }, { proof }) {
    const { evidenceId } = proof
    return [
      reviewText(proof, language, t),
      ' ',
      button(t('Copy evidence ID'), `evidence:${id}`, () => act.copyEvidence(evidenceId), {
        label: t('Copy evidence ID: {id}', { id: evidenceId.slice(0, 8) })
      })
    ]
  }

  const testLines = (tests) => [
    ...tests.map((link) => element('div', {}, linkName(link, t))),
    line(t('No result is known for one test alone.'))
  ]

  function facts(row, whole, canShow) {
    const { evidence, links } = whole
    const { proof, compared } = evidence
    const tests = links.filter(isLinkedTest)
    const changes = changeLines(row, evidence, canShow)
    const isCompared = compared !== null && compared.status !== 'unavailable'
    return [
      ...(proof
        ? [
            ['Planned', [plannedText(evidence, t)]],
            ['Verified', [verifiedText(evidence, language, t)]],
            ['Contradicted', [contradictedText(evidence, t)]],
            ...(proof.evidenceId ? [['Review', reviewLine(row, evidence)]] : [])
          ]
        : []),
      ...(tests.length > 0 ? [['Tests linked', testLines(tests)]] : []),
      ...(changes.length > 0
        ? [['Changed here', changes]]
        : isCompared && links.length > 0
          ? [['Changed here', [t('No change was found in the linked code.')]]]
          : [])
    ]
  }

  function otherReviews(row, whole, { openReviews, otherReviews: known }) {
    const isOpen = openReviews.has(row.id)
    const toggle = button(t('Other reviews'), `reviews:${row.id}`, () => act.toggleReviews(row), {
      label: t('Other reviews: {name}', { name: rowName(whole, t) }),
      'aria-expanded': String(isOpen)
    })
    const actions = element('div', { class: 'actions' }, toggle)
    if (!isOpen) {
      return [actions]
    }
    const history = known.get(reviewOf(whole))
    if (!history || history.entries.length === 0) {
      const text =
        history === undefined
          ? 'Loading…'
          : history === null
            ? "The other reviews couldn't be read."
            : 'There are no other reviews.'
      return [actions, element('p', {}, t(text))]
    }
    const { entries, earlierOmitted } = history
    return [
      actions,
      element(
        'ul',
        { class: 'history', 'aria-label': t('Other reviews') },
        ...entries.map((one) => element('li', {}, otherReviewText(one, language, t))),
        earlierOmitted > 0
          ? element('li', {}, t('Older reviews not shown: {count}', { count: earlierOmitted }))
          : null
      )
    ]
  }

  /** `row` is what the list shows, and `whole` the requirement that was read for it. */
  return (row, whole, { canShow, ...model }) => {
    const { proof, verification, compared, changed, unresolved } = whole.evidence
    if (!proof && changed.length + unresolved.length === 0) {
      return null
    }
    const title = t('Proof for requirement {id}', { id: whole.requirementId })
    return element(
      'div',
      { class: 'proof', role: 'group', 'aria-label': title },
      element('h3', {}, title),
      compared
        ? line(t('This is about the workspace as it is now, not the versions you are comparing.'))
        : null,
      whole.scenarioId !== null
        ? line(t('A review judges the whole requirement, and not one of its scenarios alone.'))
        : null,
      element(
        'dl',
        {},
        ...facts(row, whole, canShow).flatMap(([name, parts]) => [
          element('dt', {}, t(name)),
          element('dd', {}, ...parts)
        ])
      ),
      ...(proof && verification.hasResults ? otherReviews(row, whole, model) : [])
    )
  }
}
