import { Fragment } from 'react'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'

const NOTE_CLASS = 'rounded-md bg-muted/50 px-2 py-1.5 text-xs text-muted-foreground'

/** Above the skill rows: this engine takes no extra skills, so a pick sends a pointer to the file;
 *  `cli-version` says it is this install's version that cannot. */
export function SkillPickToUseNote({
  engine,
  reason = 'engine'
}: {
  engine: string
  reason?: 'engine' | 'cli-version'
}): React.JSX.Element {
  return (
    <p role="note" data-skill-menu-note="pick-to-use" className={cn(NOTE_CLASS, 'mb-1')}>
      {reason === 'cli-version'
        ? translate(
            'components.chat.composer.skillPickToUseVersionNote',
            "This {{engine}} version can't load shared skills. Update it to use them without picking.",
            { engine }
          )
        : translate(
            'components.chat.composer.skillPickToUseNote',
            "{{engine}} can't load shared skills on its own. Picking one sends the agent a pointer to its SKILL.md; the agent won't choose shared skills by itself.",
            { engine }
          )}
    </p>
  )
}

/** Below the skill rows: where to find the paths of a name that two skills share. */
export function SkillClashNote(): React.JSX.Element {
  return (
    <p role="note" data-skill-menu-note="clash" className={cn(NOTE_CLASS, 'mt-1')}>
      {translate(
        'components.chat.composer.skillClashNote',
        'Hover the copies marker to see both paths.'
      )}
    </p>
  )
}

/** Below the skill rows: the skills that arrive or leave when this chat's engine next starts. */
export function SkillPendingNote({
  added,
  removed
}: {
  added: readonly string[]
  removed: readonly string[]
}): React.JSX.Element {
  const count = added.length + removed.length
  const changes = [
    ...(added.length > 0
      ? [
          {
            names: added.join(', '),
            words: translate('components.chat.composer.skillPendingAdded', 'added')
          }
        ]
      : []),
    ...(removed.length > 0
      ? [
          {
            names: removed.join(', '),
            words: translate('components.chat.composer.skillPendingRemoved', 'no longer shared')
          }
        ]
      : [])
  ]
  return (
    <p role="note" data-skill-menu-note="pending" className={cn(NOTE_CLASS, 'mt-1')}>
      {count === 1
        ? translate(
            'components.chat.composer.skillPendingHead_one',
            '{{count}} skill change applies on this chat’s next start:',
            { count }
          )
        : translate(
            'components.chat.composer.skillPendingHead_other',
            '{{count}} skill changes apply on this chat’s next start:',
            { count }
          )}{' '}
      {changes.map((change, index) => (
        <Fragment key={change.words}>
          {index > 0 ? ', ' : null}
          <span className="font-medium text-foreground">{change.names}</span> {change.words}
        </Fragment>
      ))}
      .
    </p>
  )
}
