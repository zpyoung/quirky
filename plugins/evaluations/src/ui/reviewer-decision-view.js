import { claimDecision } from './claim-decision-view.js'
import { button } from './datasets-view.js'
import { el, facts } from './element.js'
import { placeOf } from './review-values.js'
import { findingFacts } from './reviewer-results-view.js'

/** One finding that no rule could place, or then one claim. It never says whose it is. */
export function decisionResults({ remaining, next, claims }, context) {
  const { t, say, decide, openCase, back } = context
  const top = [
    el('div', { class: 'actions' }, button('back', t('backToComparison'), back)),
    el(
      'h1',
      { tabindex: -1, 'data-focus': 'heading' },
      t(!next && claims ? 'claim.decide' : 'decideFindings')
    )
  ]
  if (!next) {
    return claims?.next
      ? [...top, ...claimDecision(claims, context)]
      : [...top, el('p', {}, t(claims ? 'claim.nothingToDecide' : 'nothingToDecide'))]
  }
  const { groupId, caseKey, requirements, finding, defects } = next
  const choice = el(
    'select',
    { id: 'verdict', 'data-focus': 'verdict' },
    el('option', { value: '' }, t('chooseVerdict')),
    el('option', { value: 'false-alarm' }, t('verdict.false-alarm')),
    el('option', { value: 'new-defect' }, t('verdict.new-defect')),
    defects.map(({ id, isRuled, path, line, observed }) =>
      el(
        'option',
        { value: `defect:${id}` },
        t('sameAs', {
          defect: isRuled ? `${placeOf({ path, line })} ${observed}`.slice(0, 80) : id
        })
      )
    )
  )
  const note = el('textarea', { id: 'decision-note', rows: 3, maxlength: 2000 })
  const save = () => {
    if (!choice.value || !note.value.trim()) {
      say(t('decisionNeeded'), true)
      return
    }
    const defectId = choice.value.startsWith('defect:') ? choice.value.slice(7) : undefined
    decide({
      groupId,
      verdict: defectId ? 'defect' : choice.value,
      note: note.value,
      ...(defectId && { defectId })
    })
  }
  return [
    ...top,
    el('p', { class: 'muted' }, t('decideNote', { count: remaining })),
    el(
      'section',
      { 'aria-label': t('finding') },
      el('h2', {}, t('finding')),
      facts(findingFacts(finding, context)),
      el(
        'div',
        { class: 'actions' },
        button('open-case', t('openCase'), () => openCase(caseKey))
      )
    ),
    defects.length > 0
      ? el(
          'section',
          { 'aria-label': t('document.defects') },
          el('h2', {}, t('document.defects')),
          defects.map(({ id, expected, observed, ...place }) =>
            facts([
              [t('defect'), el('span', { class: 'identifier' }, id)],
              [t('place'), placeOf(place)],
              [t('expected'), expected],
              [t('observed'), observed]
            ])
          )
        )
      : null,
    requirements
      ? el(
          'section',
          { 'aria-label': t('document.requirements') },
          el('h2', {}, t('document.requirements')),
          el('p', { class: 'prose' }, requirements)
        )
      : null,
    el(
      'section',
      { 'aria-label': t('decision') },
      el('h2', {}, t('decision')),
      el(
        'div',
        { class: 'fields wide' },
        el('div', {}, el('label', { for: 'verdict' }, t('decision')), choice),
        el('div', {}, el('label', { for: 'decision-note' }, t('reviewNote')), note)
      ),
      el('p', { class: 'muted' }, t('decisionFinal')),
      el('div', { class: 'actions' }, button('save-decision', t('saveDecision'), save))
    )
  ].filter(Boolean)
}
