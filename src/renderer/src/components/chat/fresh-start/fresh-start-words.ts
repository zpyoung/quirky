import { translate } from '@/i18n/i18n'
import type {
  FreshStartEndingLimit,
  FreshStartItem,
  FreshStartLeft
} from '../../../../../shared/fresh-start'
import type { FreshStartStop } from '../../../../../shared/fresh-start-flow'

export const startFreshWords = (): string =>
  translate('components.chat.freshStart.button', 'Start fresh')

export function freshStartItemLabel({ kind, standing }: FreshStartItem): string {
  switch (kind) {
    case 'request':
      return translate('components.chat.freshStart.request', 'Your request')
    case 'message':
      return translate('components.chat.freshStart.message', 'You said earlier')
    case 'steering':
      return translate('components.chat.freshStart.steering', 'You added while it worked')
    case 'goal':
      return translate('components.chat.freshStart.goal', 'Goal')
    case 'pin':
      return translate('components.chat.freshStart.pin', 'Pinned by you')
    case 'workspace':
      return translate('components.chat.freshStart.workspace', 'Workspace')
    case 'check':
      return translate('components.chat.freshStart.check', 'Check')
    case 'file':
      return standing === 'unverified'
        ? translate('components.chat.freshStart.changedFile', 'File changed before')
        : translate('components.chat.freshStart.namedFile', 'File you named')
    case 'attempt':
      return translate('components.chat.freshStart.attempt', 'Earlier attempt')
    case 'claim':
      return translate('components.chat.freshStart.claim', 'The agent said this passed')
  }
}

/** Null where the person's own words need no word about their truth. */
export function freshStartStandingWords(standing: FreshStartItem['standing']): string | null {
  switch (standing) {
    case 'approved':
      return null
    case 'verified':
      return translate('components.chat.freshStart.verified', 'Passed, checked by Quirky')
    case 'failed':
      return translate('components.chat.freshStart.failed', 'Failed')
    case 'missing':
      return translate('components.chat.freshStart.missing', 'Missing')
    case 'open':
    case 'unverified':
      return translate('components.chat.freshStart.unverified', 'Not verified')
  }
}

export function freshStartLeftWords({ kind, count }: FreshStartLeft): string {
  switch (kind) {
    case 'agent-messages':
      return translate('components.chat.freshStart.agentMessages', 'Agent messages: {{count}}', {
        count
      })
    case 'tool-calls':
      return translate(
        'components.chat.freshStart.toolCalls',
        'Tool calls with output: {{count}}',
        {
          count
        }
      )
    case 'unsent-messages':
      return translate('components.chat.freshStart.unsent', 'Messages not sent yet: {{count}}', {
        count
      })
    case 'older-messages':
      return translate('components.chat.freshStart.older', 'Your older messages: {{count}}', {
        count
      })
    case 'cut-characters':
      return translate(
        'components.chat.freshStart.cut',
        'Characters cut from your long messages: {{count}}',
        { count }
      )
    case 'suggested-pins':
      return translate(
        'components.chat.freshStart.suggested',
        'Pins the agent suggested: {{count}}',
        {
          count
        }
      )
    case 'unfinished-calls':
      return translate(
        'components.chat.freshStart.unfinished',
        'Unfinished tool calls: {{count}}',
        {
          count
        }
      )
    case 'specialist-answers':
      return translate(
        'components.chat.freshStart.specialistAnswers',
        'Answers of specialists: {{count}}',
        { count }
      )
  }
}

export function freshStartEndingLimitWords(limit: FreshStartEndingLimit): string {
  switch (limit) {
    case 'time':
      return translate(
        'components.chat.freshStart.ends.time',
        'This chat’s time limit ends with it. The new chat has none.'
      )
    case 'cost':
      return translate(
        'components.chat.freshStart.ends.cost',
        'This chat’s cost limit ends with it. The new chat has none.'
      )
    case 'isolation':
      return translate(
        'components.chat.freshStart.ends.isolation',
        'This chat works without your own settings. The new chat uses them.'
      )
  }
}

export function freshStartStopWords(reason: FreshStartStop): string {
  switch (reason) {
    case 'changed':
      return translate(
        'components.chat.freshStart.stop.changed',
        'The chat or a file you named changed since this was shown. Check it again.'
      )
    case 'nothing-asked':
      return translate(
        'components.chat.freshStart.stop.nothingAsked',
        'This chat has no request to go on with.'
      )
    case 'unsupported':
      return translate(
        'components.chat.freshStart.stop.unsupported',
        'This chat can’t be started fresh.'
      )
    case 'person-only':
      return translate(
        'components.chat.freshStart.stop.personOnly',
        'Only a person can start a chat fresh.'
      )
    case 'agent-running':
      return translate(
        'components.chat.freshStart.stop.agentRunning',
        'Quirky couldn’t confirm that this chat’s agent stopped, so it started no second one.'
      )
    case 'create-failed':
      return translate(
        'components.chat.freshStart.stop.createFailed',
        'The new chat could not be made. Your files and this chat are as they were.'
      )
    case 'unconfirmed':
      return translate(
        'components.chat.freshStart.stop.unconfirmed',
        'No answer came back, so the new chat may be there already. Checking again never makes a second one.'
      )
    case 'unavailable':
    case 'unrecognized':
    case 'failed':
      return translate(
        'components.chat.freshStart.stop.failed',
        'Quirky couldn’t start fresh. No new chat was made.'
      )
  }
}
