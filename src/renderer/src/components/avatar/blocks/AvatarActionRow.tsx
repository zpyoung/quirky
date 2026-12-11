import { CircleAlert, Play } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { AvatarVerb } from '../../../../../shared/avatar/avatar-verb-definition'
import { findAvatarVerb } from '../../../../../shared/avatar/avatar-verbs'
import type { AvatarLogEntry } from '../../../../../shared/avatar/avatar-types'
import { useAvatarHostName } from './avatar-item-labels'

const timeOf = (at: number): string =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

function stringField(entry: AvatarLogEntry, key: string): string | null {
  const value = entry.body[key]
  return typeof value === 'string' ? value : null
}

/** What the avatar did, as a short past-tense label for the verb it ran. */
function actionText(verb: string | null): string {
  const known = verb === null ? undefined : findAvatarVerb(verb)
  if (known === undefined) {
    return verb || translate('components.avatar.blocks.action.unknown', 'Acted')
  }
  return verbLabel(known)
}

function verbLabel(verb: AvatarVerb): string {
  switch (verb.name) {
    case 'worktree.create':
      return translate('components.avatar.blocks.action.verb.createdWorktree', 'Created a worktree')
    case 'agent.launch':
      return translate('components.avatar.blocks.action.verb.startedAgent', 'Started an agent')
    case 'workstream.create':
      return translate(
        'components.avatar.blocks.action.verb.startedWorkstream',
        'Started a workstream'
      )
    case 'loops:create':
      return translate('components.avatar.blocks.action.verb.startedLoop', 'Started a loop')
    case 'heimdall:enroll':
      return translate('components.avatar.blocks.action.verb.enrolledWatcher', 'Enrolled a watcher')
    case 'automation.create':
      return translate(
        'components.avatar.blocks.action.verb.createdAutomation',
        'Created an automation'
      )
    case 'automation.runNow':
      return translate('components.avatar.blocks.action.verb.ranAutomation', 'Ran automation')
    case 'loops:pause':
      return translate('components.avatar.blocks.action.verb.pausedLoop', 'Paused loop')
    case 'loops:resume':
      return translate('components.avatar.blocks.action.verb.resumedLoop', 'Resumed loop')
    case 'loops:stop':
      return translate('components.avatar.blocks.action.verb.stoppedLoop', 'Stopped loop')
    case 'loops:steer':
      return translate('components.avatar.blocks.action.verb.steeredLoop', 'Steered loop')
    case 'loops:edit':
      return translate('components.avatar.blocks.action.verb.editedLoop', 'Edited loop')
    case 'automation.update':
      return translate('components.avatar.blocks.action.verb.editedAutomation', 'Edited automation')
    case 'heimdall:command':
      return translate('components.avatar.blocks.action.verb.commandedWatcher', 'Changed watcher')
    case 'worktree.rm':
      return translate('components.avatar.blocks.action.verb.removedWorktree', 'Removed worktree')
    case 'hostedReview.merge':
      return translate('components.avatar.blocks.action.verb.mergedReview', 'Merged review')
    case 'liaison_message':
      return translate('components.avatar.blocks.action.verb.messagedLiaison', 'Messaged liaison')
    case 'avatar_settle':
      return translate('components.avatar.blocks.action.verb.settledItem', 'Settled an item')
    case 'avatar_pass':
      return translate('components.avatar.blocks.action.verb.passedItems', 'Passed items to you')
    case 'avatar_rule_add':
      return translate('components.avatar.blocks.action.verb.addedRule', 'Added a rule')
    case 'avatar_rule_remove':
      return translate('components.avatar.blocks.action.verb.removedRule', 'Removed a rule')
    case 'avatar_directive':
      return translate('components.avatar.blocks.action.verb.notedDirective', 'Noted a directive')
    default:
      return verb.effect === 'read'
        ? translate('components.avatar.blocks.action.verb.lookedUp', 'Looked something up')
        : `${translate('components.avatar.blocks.action.unknown', 'Acted')} · ${verb.name}`
  }
}

/** A quiet line in the avatar's chat for something it started, steered or stopped. */
export function AvatarActionRow({ entry }: { entry: AvatarLogEntry }): React.JSX.Element {
  const failed = stringField(entry, 'failed')
  const host = useAvatarHostName(stringField(entry, 'host') ?? entry.target?.hostId ?? 'local')
  const target = entry.target
    ? `${entry.target.kind} ${entry.target.id}${host === null ? '' : ` · ${host}`}`
    : null
  const Glyph = failed === null ? Play : CircleAlert
  return (
    <div
      role="status"
      data-chat-row="avatar-action"
      data-failed={failed === null ? 'false' : 'true'}
      className="flex min-w-0 items-start gap-2 text-xs text-chat-foreground-faint"
    >
      <Glyph
        aria-hidden="true"
        className={
          failed === null
            ? 'mt-0.5 size-3.5 shrink-0 text-primary'
            : 'mt-0.5 size-3.5 shrink-0 text-destructive'
        }
      />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <b className="font-semibold text-chat-foreground">
          {actionText(stringField(entry, 'verb'))}
        </b>
        {target === null ? null : <span>{` · ${target}`}</span>}
        {failed === null ? null : (
          <span className="text-destructive">
            {` · ${translate('components.avatar.blocks.action.failed', 'failed: {{code}}', { code: failed })}`}
          </span>
        )}
      </span>
      <time
        dateTime={new Date(entry.at).toISOString()}
        className="shrink-0 whitespace-nowrap tabular-nums"
      >
        {timeOf(entry.at)}
      </time>
    </div>
  )
}
