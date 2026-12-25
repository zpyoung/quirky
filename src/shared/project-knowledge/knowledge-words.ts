// The words for a project's knowledge that the desktop and the phone share. Each brings its own
// `translate`, which keeps that name so the string extraction finds the keys here.

import type {
  KnowledgeConfidence,
  KnowledgeHold,
  KnowledgeKind,
  KnowledgeUse
} from './project-knowledge'

export type Translate = (key: string, fallback: string, options?: Record<string, unknown>) => string

export function kindWords(translate: Translate, kind: KnowledgeKind): string {
  switch (kind) {
    case 'decision':
      return translate('components.chat.knowledge.kindDecision', 'Decision')
    case 'invariant':
      return translate('components.chat.knowledge.kindInvariant', 'Must always hold')
    case 'failure-mode':
      return translate('components.chat.knowledge.kindFailure', 'Known failure')
    case 'guidance':
      return translate('components.chat.knowledge.kindGuidance', 'Guidance')
    case 'pattern':
      return translate('components.chat.knowledge.kindPattern', 'Pattern')
    case 'preference':
      return translate('components.chat.knowledge.kindPreference', 'Preference')
  }
}

export function confidenceWords(translate: Translate, confidence: KnowledgeConfidence): string {
  switch (confidence) {
    case 'low':
      return translate('components.chat.knowledge.confidenceLow', 'Low confidence')
    case 'medium':
      return translate('components.chat.knowledge.confidenceMedium', 'Medium confidence')
    case 'high':
      return translate('components.chat.knowledge.confidenceHigh', 'High confidence')
  }
}

export function usageWords(translate: Translate, use: KnowledgeUse): string {
  switch (use) {
    case 'sent-next':
      return translate('components.chat.knowledge.useSentNext', 'In the next request')
    case 'over-budget':
      return translate('components.chat.knowledge.useOverBudget', 'No room')
    case 'not-relevant':
      return translate('components.chat.knowledge.useNotRelevant', 'Not about this work')
    case 'held':
      return translate('components.chat.knowledge.useHeld', 'Held back')
    case 'waiting':
      return translate('components.chat.knowledge.useWaiting', 'Waiting for you')
    case 'rejected':
      return translate('components.chat.knowledge.useRejected', 'Rejected')
    case 'superseded':
      return translate('components.chat.knowledge.useSuperseded', 'Replaced')
    case 'off':
      return translate('components.chat.knowledge.useOff', 'Not sent')
  }
}

/** Why an entry in force isn't sent from this workspace now. */
export function holdWords(translate: Translate, hold: KnowledgeHold): string {
  switch (hold.reason) {
    case 'symbol-gone':
      return translate(
        'components.chat.knowledge.holdSymbolGone',
        '{{symbol}} is no longer in {{path}}',
        { symbol: hold.symbol, path: hold.path }
      )
    case 'file-changed':
      return translate('components.chat.knowledge.holdFileChanged', '{{path}} has changed', {
        path: hold.path
      })
    case 'file-gone':
      return translate('components.chat.knowledge.holdFileGone', '{{path}} is gone', {
        path: hold.path
      })
    case 'file-unreadable':
      return translate('components.chat.knowledge.holdFileUnreadable', '{{path}} can’t be read', {
        path: hold.path
      })
    case 'check-failing':
      return translate(
        'components.chat.knowledge.holdCheckFailing',
        'The check {{check}} fails now',
        { check: hold.checkId }
      )
    case 'conflicts':
      return hold.where === 'pinned'
        ? translate(
            'components.chat.knowledge.holdConflictsPinned',
            'It goes against what you pinned: “{{quote}}”',
            { quote: hold.quote }
          )
        : translate(
            'components.chat.knowledge.holdConflicts',
            'It goes against {{where}}: “{{quote}}”',
            { where: hold.where, quote: hold.quote }
          )
    case 'source':
      return sourceWords(translate, hold.state)
  }
}

export function sourceWords(
  translate: Translate,
  state: Extract<KnowledgeHold, { reason: 'source' }>['state']
): string {
  switch (state) {
    case 'changed':
      return translate('components.chat.knowledge.sourceChanged', 'Its source has changed')
    case 'stale':
      return translate('components.chat.knowledge.sourceStale', 'Its source is out of date')
    case 'revoked':
      return translate('components.chat.knowledge.sourceRevoked', 'Its source was withdrawn')
    case 'superseded':
      return translate('components.chat.knowledge.sourceSuperseded', 'Its source was replaced')
    case 'missing':
      return translate(
        'components.chat.knowledge.sourceMissing',
        'The link to its source was removed'
      )
    case 'current':
      return translate('components.chat.knowledge.sourceCurrent', 'Its source is unchanged')
  }
}
