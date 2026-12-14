import { translate } from '@/i18n/i18n'
import type { MercuryMigrationStatus } from '../../../../shared/mercury-migration'

/**
 * Where the move stands, as the migration panel says it. The engines the profiles actually run on
 * win over the last recorded decision, since a run cut short moves some profiles before it records
 * one; a new install that starts on Mercury keeps its first-run wording.
 */
export function mercuryMigrationDecisionText(status: MercuryMigrationStatus): string {
  const total = status.slots.length
  const onMercury = status.slots.filter((slot) => slot.engine === 'mercury').length
  const allOnMercury = (): string =>
    translate('components.mercury-migration.migrated', 'The avatar and bots run on Mercury.')
  if (onMercury > 0 && onMercury < total) {
    return translate(
      'components.mercury-migration.migratedPartly',
      '{{count}} of {{total}} run on Mercury. Review the move to see what the rest need.',
      { count: onMercury, total }
    )
  }
  const everyOnMercury = total > 0 && onMercury === total
  switch (status.decision) {
    case 'migrated':
      return everyOnMercury || total === 0 ? allOnMercury() : onClaude()
    case 'declined':
      return everyOnMercury
        ? allOnMercury()
        : translate(
            'components.mercury-migration.declined',
            'You chose to keep Claude. You can review the move any time.'
          )
    case 'rolled-back':
      return everyOnMercury
        ? allOnMercury()
        : translate(
            'components.mercury-migration.rolledBack',
            'You moved back to Claude. Mercury stores stay on this host.'
          )
    case 'undecided':
      if (status.defaultEngine === 'mercury') {
        return translate(
          'components.mercury-migration.newInstall',
          'New profiles start on Mercury. Nothing runs or charges until you add a key and allow API charges.'
        )
      }
      if (everyOnMercury) {
        return allOnMercury()
      }
      return status.stage === 'default'
        ? translate(
            'components.mercury-migration.offerDefault',
            'Mercury is now the recommended engine for the avatar and bots. Nothing moves until you review it.'
          )
        : onClaude()
  }
}

function onClaude(): string {
  return translate(
    'components.mercury-migration.undecided',
    'The avatar and bots run on Claude. Nothing moves until you review it.'
  )
}
