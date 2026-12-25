import { translate } from '@/i18n/i18n'
import type {
  ChatContextEntry,
  ChatContextScope,
  ChatContextSection,
  ChatContextStanding
} from '../../../../../shared/chat-context/chat-context'
import type { ChatContextProblem } from './use-chat-context'

/** Whether requests carry the planned entries now, or will once the chat starts. */
export function sendsPins({ state }: ChatContextStanding): boolean {
  return state === 'on' || state === 'waiting'
}

export function sectionWords(section: ChatContextSection): string {
  switch (section) {
    case 'project':
      return translate('components.chat.context.sectionProject', 'Project instructions')
    case 'goal':
      return translate('components.chat.context.sectionGoal', 'Goal and acceptance criteria')
    case 'working':
      return translate('components.chat.context.sectionWorking', 'Working context')
    case 'evidence':
      return translate('components.chat.context.sectionEvidence', 'Verified evidence')
    case 'history':
      return translate('components.chat.context.sectionHistory', 'History and on-demand items')
  }
}

export function scopeWords(scope: ChatContextScope | 'resource'): string {
  switch (scope) {
    case 'workspace':
      return translate('components.chat.context.scopeWorkspace', 'Every chat in this workspace')
    case 'objective':
      return translate('components.chat.context.scopeObjective', 'Until the goal changes')
    case 'chat':
      return translate('components.chat.context.scopeChat', 'This chat')
    case 'resource':
      return translate('components.chat.context.scopeResource', 'Project resource')
  }
}

export function authorWords(author: ChatContextEntry['author']): string {
  switch (author) {
    case 'user':
      return translate('components.chat.context.authorUser', 'Pinned by you')
    case 'agent':
      return translate('components.chat.context.authorAgent', 'Suggested by the agent')
    case 'resource':
      return translate('components.chat.context.authorResource', 'From Project Resources')
  }
}

export function policyWords(policy: NonNullable<ChatContextEntry['policy']>): string {
  switch (policy) {
    case 'required':
      return translate('components.chat.context.policyRequired', 'Required')
    case 'on-demand':
      return translate('components.chat.context.policyOnDemand', 'On demand')
    case 'reference':
      return translate('components.chat.context.policyReference', 'Reference')
    case 'evidence':
      return translate('components.chat.context.policyEvidence', 'Approved evidence')
    case 'human-only':
      return translate('components.chat.context.policyHumanOnly', 'People only')
  }
}

/** Why the next request will or won't hold an entry. */
export function reasonWords(reason: ChatContextEntry['reason']): string {
  switch (reason) {
    case 'required':
      return translate('components.chat.context.reasonRequired', 'It’s required')
    case 'fits':
      return translate('components.chat.context.reasonFits', 'It fits')
    case 'handle-only':
      return translate(
        'components.chat.context.reasonHandleOnly',
        'Only its name; the agent can ask for the rest'
      )
    case 'over-budget':
      return translate(
        'components.chat.context.reasonOverBudget',
        'No room: unpin something, or make this required'
      )
    case 'too-large':
      return translate(
        'components.chat.context.reasonTooLarge',
        'Too large to send, even though it’s required'
      )
    case 'duplicate':
      return translate(
        'components.chat.context.reasonDuplicate',
        'The same text is already included'
      )
    case 'suggested':
      return translate('components.chat.context.reasonSuggested', 'Waiting for you to pin it')
    case 'superseded':
      return translate('components.chat.context.reasonSuperseded', 'The goal changed')
    case 'human-only':
      return translate('components.chat.context.reasonHumanOnly', 'Only people may see it')
  }
}

/** What stands between the pins and the agent; null when nothing does. */
export function standingWords(standing: ChatContextStanding): string | null {
  if (standing.state === 'on') {
    return null
  }
  if (standing.state === 'waiting') {
    return translate(
      'components.chat.context.waiting',
      'Pinned context is on. It’s added when the chat next runs.'
    )
  }
  if (standing.state === 'unsupported') {
    return translate('components.chat.context.unsupported', 'This agent can’t take pinned context.')
  }
  const build = standing.build ?? translate('components.chat.context.thisVersion', 'this version')
  switch (standing.reason) {
    case 'turned-off':
      return translate(
        'components.chat.context.turnedOff',
        'Pinned context is off, so nothing here is sent. Turn it on in Settings → Plugins.'
      )
    case 'not-tested':
      return translate(
        'components.chat.context.notTested',
        'Nothing here is sent. This module changes what the model receives, and Quirky hasn’t tested it with {{build}}.',
        { build }
      )
    case 'does-not-work':
      return translate(
        'components.chat.context.doesNotWork',
        'Nothing here is sent. Pinned context doesn’t work with {{build}}.',
        { build }
      )
    case 'not-running':
      return translate(
        'components.chat.context.notRunning',
        'Nothing here is sent, because Quirky’s extension isn’t connected to this chat.'
      )
  }
}

export function problemWords(problem: ChatContextProblem): string {
  switch (problem) {
    case 'changed':
      return translate(
        'components.chat.context.problemChanged',
        'It changed in the meantime. Check it and try again.'
      )
    case 'looks-like-credential':
      return translate(
        'components.chat.context.problemCredential',
        'This looks like a password or key, so it wasn’t saved.'
      )
    case 'too-long':
      return translate('components.chat.context.problemTooLong', 'This is too long. Shorten it.')
    case 'scope-full':
      return translate(
        'components.chat.context.problemScopeFull',
        'There’s no room for more here. Remove a pin first.'
      )
    case 'no-goal':
      return translate('components.chat.context.problemNoGoal', 'Set a goal first.')
    case 'unavailable':
      return translate(
        'components.chat.context.problemUnavailable',
        'This chat’s pinned context can’t be changed right now.'
      )
    case 'not-reached':
      return translate(
        'components.chat.context.problemNotReached',
        'Quirky couldn’t reach this chat’s computer. Try again.'
      )
  }
}

/** A part of a request, or that it couldn't be told apart in this provider's format. */
export function partWords(count: number | null): string {
  return count === null
    ? translate('components.chat.context.partNotFound', 'Not found in the request')
    : tokenWords(count)
}

export function tokenWords(count: number): string {
  return translate('components.chat.context.tokens', 'about {{number}} tokens', {
    number: count.toLocaleString()
  })
}
