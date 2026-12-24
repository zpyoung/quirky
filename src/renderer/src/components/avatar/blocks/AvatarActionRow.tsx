import { CircleAlert, Play } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { getActivityThreadWorkspaceTitle } from '@/lib/activity-thread-display'
import { useAppStore } from '@/store'
import { localizeTerminalSpawnHints } from '../../terminal-pane/terminal-spawn-error-display'
import type { AvatarVerb } from '../../../../../shared/avatar/avatar-verb-definition'
import { findAvatarVerb } from '../../../../../shared/avatar/avatar-verbs'
import { parseWorkspaceKey } from '../../../../../shared/workspace-scope'
import type { AvatarLogEntry, AvatarTarget } from '../../../../../shared/avatar/avatar-types'
import { useAvatarHostName } from './avatar-item-labels'

const timeOf = (at: number): string =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

function stringField(entry: AvatarLogEntry, key: string): string | null {
  const value = entry.body[key]
  return typeof value === 'string' ? value : null
}

const CODE_THEN_MESSAGE = /^[a-z][a-z0-9_]*: (.+)$/s

/** The host's own words for a failure: the saved reason, else the message a plugin failure keeps after its code. */
function failureMessage(failed: string, reason: string | null): string | null {
  if (reason !== null) {
    return reason
  }
  const message = CODE_THEN_MESSAGE.exec(failed)?.[1]?.trim()
  return message ? message : null
}

/** What the avatar did, as a short past-tense label for the verb it ran. */
function actionText(verb: string | null): string {
  const known = verb === null ? undefined : findAvatarVerb(verb)
  if (known === undefined) {
    return verb || translate('components.avatar.blocks.action.unknown', 'Acted')
  }
  return verbLabel(known)
}

/** What the avatar tried and didn't manage, so a failed row never reads as done. */
function failedActionText(verb: string | null): string {
  switch (verb) {
    case 'worktree.create':
      return translate(
        'components.avatar.blocks.action.failedVerb.createWorktree',
        "Couldn't create a worktree"
      )
    case 'agent.launch':
      return translate(
        'components.avatar.blocks.action.failedVerb.startAgent',
        "Couldn't start an agent"
      )
    case 'loops:create':
      return translate(
        'components.avatar.blocks.action.failedVerb.startLoop',
        "Couldn't start a loop"
      )
    case 'automation.create':
      return translate(
        'components.avatar.blocks.action.failedVerb.createAutomation',
        "Couldn't create an automation"
      )
    case 'automation.runNow':
      return translate(
        'components.avatar.blocks.action.failedVerb.runAutomation',
        "Couldn't run the automation"
      )
    case 'worktree.rm':
      return translate(
        'components.avatar.blocks.action.failedVerb.removeWorktree',
        "Couldn't remove the worktree"
      )
    case 'hostedReview.merge':
      return translate(
        'components.avatar.blocks.action.failedVerb.mergeReview',
        "Couldn't merge the review"
      )
    default:
      return translate(
        'components.avatar.blocks.action.failedVerb.other',
        "Didn't happen: {{action}}",
        {
          action: actionText(verb)
        }
      )
  }
}

/** The workspace's name as the sidebar shows it, else the folder name from its id. */
function useWorkspaceName(target: AvatarTarget | null): string | null {
  const worktreeId = target?.kind === 'worktree' ? target.id : null
  const loadedName = useAppStore((state) => {
    const worktree = worktreeId === null ? undefined : state.getKnownWorktreeById(worktreeId)
    return worktree === undefined ? null : getActivityThreadWorkspaceTitle(worktree)
  })
  if (worktreeId === null) {
    return null
  }
  if (loadedName !== null) {
    return loadedName
  }
  if (parseWorkspaceKey(worktreeId)?.type === 'folder') {
    return translate('components.avatar.blocks.action.folderWorkspace', 'a folder workspace')
  }
  const separator = worktreeId.indexOf('::')
  const path = separator === -1 ? worktreeId : worktreeId.slice(separator + 2)
  const trimmed = path.replace(/\/+$/, '')
  return trimmed.slice(trimmed.lastIndexOf('/') + 1) || worktreeId
}

function verbLabel(verb: AvatarVerb): string {
  switch (verb.name) {
    case 'worktree.create':
      return translate('components.avatar.blocks.action.verb.createdWorktree', 'Created a worktree')
    case 'agent.launch':
      return translate('components.avatar.blocks.action.verb.startedAgent', 'Started an agent')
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
        : verb.summary
  }
}

/** A quiet line in the avatar's chat for something it started, steered or stopped. */
export function AvatarActionRow({ entry }: { entry: AvatarLogEntry }): React.JSX.Element {
  const failed = stringField(entry, 'failed')
  const verb = stringField(entry, 'verb')
  const host = useAvatarHostName(stringField(entry, 'host') ?? entry.target?.hostId ?? 'local')
  const workspaceName = useWorkspaceName(entry.target)
  const targetName = entry.target
    ? (workspaceName ?? `${entry.target.kind} ${entry.target.id}`)
    : null
  const target = targetName === null ? null : `${targetName}${host === null ? '' : ` · ${host}`}`
  const reason = failed === null ? null : failureMessage(failed, stringField(entry, 'reason'))
  const Glyph = failed === null ? Play : CircleAlert
  return (
    <div
      role="status"
      data-chat-row="avatar-action"
      data-failed={failed === null ? 'false' : 'true'}
      className={
        failed === null
          ? 'flex min-w-0 items-center gap-2 text-xs text-chat-foreground-faint'
          : 'flex min-w-0 items-start gap-2 text-xs text-chat-foreground-faint'
      }
    >
      <Glyph
        aria-hidden="true"
        className={
          failed === null
            ? 'size-3.5 shrink-0 text-primary'
            : 'mt-px size-3.5 shrink-0 text-destructive'
        }
      />
      <span className={failed === null ? 'min-w-0 truncate' : 'min-w-0 break-words'}>
        <b className="font-semibold text-chat-foreground">
          {failed === null ? actionText(verb) : failedActionText(verb)}
        </b>
        {target === null ? null : <span>{` · ${target}`}</span>}
        {failed === null ? null : (
          <span className="text-destructive">
            {` · ${
              reason === null
                ? translate('components.avatar.blocks.action.failed', 'failed: {{code}}', {
                    code: failed
                  })
                : localizeTerminalSpawnHints(reason)
            }`}
          </span>
        )}
        <span>{` · ${timeOf(entry.at)}`}</span>
      </span>
    </div>
  )
}
