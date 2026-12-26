import type {
  FreshStartEndingLimit,
  FreshStartItem,
  FreshStartLeft
} from '../../../../src/shared/fresh-start'
import type { FreshStartStop } from '../../../../src/shared/fresh-start-flow'
import type { Translate } from '../../i18n/mobile-i18n'

export const mobileStartFreshWords = (t: Translate): string =>
  t('session.freshStart.button', 'Start fresh')

/** What an item is, in desktop's words. */
export function mobileFreshStartItemLabel(
  { kind, standing }: FreshStartItem,
  t: Translate
): string {
  switch (kind) {
    case 'request':
      return t('session.freshStart.request', 'Your request')
    case 'message':
      return t('session.freshStart.message', 'You said earlier')
    case 'steering':
      return t('session.freshStart.steering', 'You added while it worked')
    case 'goal':
      return t('session.freshStart.goal', 'Goal')
    case 'pin':
      return t('session.freshStart.pin', 'Pinned by you')
    case 'workspace':
      return t('session.freshStart.workspace', 'Workspace')
    case 'check':
      return t('session.freshStart.check', 'Check')
    case 'file':
      return standing === 'unverified'
        ? t('session.freshStart.changedFile', 'File changed before')
        : t('session.freshStart.namedFile', 'File you named')
    case 'attempt':
      return t('session.freshStart.attempt', 'Earlier attempt')
    case 'claim':
      return t('session.freshStart.claim', 'The agent said this passed')
  }
}

/** Null where the person's own words need no word about their truth. */
export function mobileFreshStartStanding(
  standing: FreshStartItem['standing'],
  t: Translate
): string | null {
  switch (standing) {
    case 'approved':
      return null
    case 'verified':
      return t('session.freshStart.verified', 'Passed, checked by Quirky')
    case 'failed':
      return t('session.freshStart.failed', 'Failed')
    case 'missing':
      return t('session.freshStart.missing', 'Missing')
    case 'open':
    case 'unverified':
      return t('session.freshStart.unverified', 'Not verified')
  }
}

export function mobileFreshStartLeft({ kind, count }: FreshStartLeft, t: Translate): string {
  switch (kind) {
    case 'agent-messages':
      return t('session.freshStart.agentMessages', 'Agent messages: {{count}}', { count })
    case 'tool-calls':
      return t('session.freshStart.toolCalls', 'Tool calls with output: {{count}}', { count })
    case 'unsent-messages':
      return t('session.freshStart.unsent', 'Messages not sent yet: {{count}}', { count })
    case 'older-messages':
      return t('session.freshStart.older', 'Your older messages: {{count}}', { count })
    case 'cut-characters':
      return t('session.freshStart.cut', 'Characters cut from your long messages: {{count}}', {
        count
      })
    case 'suggested-pins':
      return t('session.freshStart.suggested', 'Pins the agent suggested: {{count}}', { count })
    case 'unfinished-calls':
      return t('session.freshStart.unfinished', 'Unfinished tool calls: {{count}}', { count })
    case 'specialist-answers':
      return t('session.freshStart.specialistAnswers', 'Answers of specialists: {{count}}', {
        count
      })
  }
}

export function mobileFreshStartEndingLimit(limit: FreshStartEndingLimit, t: Translate): string {
  switch (limit) {
    case 'time':
      return t(
        'session.freshStart.ends.time',
        'This chat’s time limit ends with it. The new chat has none.'
      )
    case 'cost':
      return t(
        'session.freshStart.ends.cost',
        'This chat’s cost limit ends with it. The new chat has none.'
      )
    case 'isolation':
      return t(
        'session.freshStart.ends.isolation',
        'This chat works without your own settings. The new chat uses them.'
      )
  }
}

export function mobileFreshStartStop(reason: FreshStartStop, t: Translate): string {
  switch (reason) {
    case 'changed':
      return t(
        'session.freshStart.stop.changed',
        'The chat or a file you named changed since this was shown. Check it again.'
      )
    case 'nothing-asked':
      return t('session.freshStart.stop.nothingAsked', 'This chat has no request to go on with.')
    case 'unsupported':
      return t('session.freshStart.stop.unsupported', 'This chat can’t be started fresh.')
    case 'person-only':
      return t('session.freshStart.stop.personOnly', 'Only a person can start a chat fresh.')
    case 'agent-running':
      return t(
        'session.freshStart.stop.agentRunning',
        'Quirky couldn’t confirm that this chat’s agent stopped, so it started no second one.'
      )
    case 'create-failed':
      return t(
        'session.freshStart.stop.createFailed',
        'The new chat could not be made. Your files and this chat are as they were.'
      )
    case 'unconfirmed':
      return t(
        'session.freshStart.stop.unconfirmed',
        'No answer came back, so the new chat may be there already. Checking again never makes a second one.'
      )
    case 'unavailable':
    case 'unrecognized':
    case 'failed':
      return t(
        'session.freshStart.stop.failed',
        'Quirky couldn’t start fresh. No new chat was made.'
      )
  }
}
