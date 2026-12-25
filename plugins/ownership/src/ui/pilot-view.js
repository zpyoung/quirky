import { el, facts, table } from './element.js'

export function pilotSection({ report }, { t, label, duration, amount }) {
  const { withoutAgents, withAgents, consultations, checks, cost, heldFor } = report
  const arms = [withoutAgents, withAgents]
  const row = (name, read) => [name, ...arms.map((arm) => String(read(arm)))]
  const known = (value) => (value === null ? t('unknown') : duration(value))
  return el(
    'section',
    { 'aria-label': t('pilot') },
    el('h2', {}, t('pilot')),
    el('p', { class: 'muted' }, t('pilotNote')),
    table(
      t('pilot'),
      [t('measure'), t('withoutAgents'), t('withAgents')],
      [
        row(t('changesChecked'), (arm) => arm.changes),
        row(t('needingAnswer'), (arm) => arm.held),
        ...['useful', 'false-objection', 'missed', 'clean'].map((verdict) =>
          row(label('verdict', verdict), (arm) => arm.verdicts[verdict])
        ),
        row(t('notReviewed'), (arm) => arm.unreviewed),
        row(t('minutes'), (arm) => arm.reviewMinutes ?? t('unknown'))
      ]
    ),
    facts([
      [t('questions'), String(consultations.asked)],
      [t('ownersWoken'), String(consultations.woken)],
      [t('sentToPerson'), String(consultations.toPerson)],
      [t('questionsOverdue'), String(consultations.overdue)],
      [t('ownerTime'), known(consultations.ownerMs)],
      [t('personTime'), known(consultations.personMs)],
      [t('checkTime'), known(checks.averageMs)],
      [
        t('ownerCost'),
        cost.totals.length === 0
          ? t(cost.quality === 'none' ? 'noCostYet' : 'unknown')
          : `${cost.totals.map(amount).join(' + ')} (${label('quality', cost.quality)})`
      ],
      heldFor.length > 0 && [
        t('heldFor'),
        el(
          'ul',
          {},
          heldFor.map(({ reason, count }) =>
            el('li', {}, `${label('reason', label('class', reason))}: ${count}`)
          )
        )
      ]
    ])
  )
}
