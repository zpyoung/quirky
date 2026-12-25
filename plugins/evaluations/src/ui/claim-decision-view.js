import { button } from './datasets-view.js'
import { el, facts } from './element.js'
import { identifier, placeOf } from './review-values.js'

const VERDICTS = ['correct', 'wrong']

function choice(type, name, value, ...label) {
  const input = el('input', { type, name, value, 'data-focus': `${name}:${value}` })
  return { input, row: el('label', { class: 'choice' }, input, el('span', {}, label)) }
}

/** One claim about what the change does. It never says who made it. */
export function claimDecision({ remaining, next }, { t, say, decideClaim, openCase }) {
  const { groupId, caseKey, requirements, claim, expected } = next
  const verdicts = VERDICTS.map((value) =>
    choice('radio', 'claim-verdict', value, t(`claim.${value}`))
  )
  const changes = expected.map(({ id, path, line, basis, statement }) =>
    choice(
      'checkbox',
      'expected-change',
      id,
      `${statement} `,
      identifier(placeOf({ path, line })),
      basis === 'conditional' ? ` (${t('claim.basis.conditional')})` : ''
    )
  )
  const note = el('textarea', { id: 'decision-note', rows: 3, maxlength: 2000 })
  const save = () => {
    const verdict = verdicts.find(({ input }) => input.checked)
    if (!verdict || !note.value.trim()) {
      say(t('decisionNeeded'), true)
      const missing = verdict ? note : verdicts[0].input
      missing.focus()
      return
    }
    decideClaim({
      groupId,
      correct: verdict.input.value === 'correct',
      expectedIds: changes.filter(({ input }) => input.checked).map(({ input }) => input.value),
      note: note.value
    })
  }
  return [
    el('p', { class: 'muted' }, t('claim.decideNote', { count: remaining })),
    el(
      'section',
      { 'aria-label': t('claim') },
      el('h2', {}, t('claim')),
      facts([
        [t('claim.statement'), claim.statement],
        [t('claim.basis'), t(`claim.basis.${claim.basis}`)],
        [t('place'), identifier(placeOf(claim))],
        !claim.located && [t('warning'), t('notLocated')]
      ]),
      el(
        'div',
        { class: 'actions' },
        button('open-case', t('openCase'), () => openCase(caseKey))
      )
    ),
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
      el('p', { class: 'muted' }, t('claim.noDefectDecision')),
      el(
        'fieldset',
        {},
        el('legend', {}, t('claim.isItCorrect')),
        verdicts.map(({ row }) => row)
      ),
      el(
        'fieldset',
        { 'aria-describedby': 'expected-change-note' },
        el('legend', {}, t('claim.aboutWhich')),
        el(
          'p',
          { id: 'expected-change-note', class: 'muted' },
          t(changes.length > 0 ? 'claim.notInList' : 'claim.noneExpected')
        ),
        changes.map(({ row }) => row)
      ),
      el(
        'div',
        { class: 'fields wide' },
        el('div', {}, el('label', { for: 'decision-note' }, t('reviewNote')), note)
      ),
      el('p', { class: 'muted' }, t('decisionFinal')),
      el('div', { class: 'actions' }, button('save-decision', t('saveDecision'), save))
    )
  ].filter(Boolean)
}
