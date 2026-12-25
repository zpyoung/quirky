// Where an entry of a project's knowledge came from, what became of it, and why a change or a send
// didn't happen, in words the desktop and the phone share.

import { sourceWords, type Translate } from './knowledge-words'
import type {
  KnowledgeEntryView,
  KnowledgeEvent,
  KnowledgeRefusal,
  ProjectKnowledgeInspection
} from './project-knowledge'

/** What `entry` replaces, or was replaced by, so nobody takes one out of force without seeing it. */
function replacementWords(
  translate: Translate,
  entry: KnowledgeEntryView,
  entries: readonly KnowledgeEntryView[]
): string | null {
  if (entry.status === 'superseded') {
    const next = entries.find(({ id }) => id === entry.supersededBy)
    return next
      ? translate('components.chat.knowledge.replacedBy', 'Replaced by “{{text}}”', {
          text: next.text
        })
      : translate(
          'components.chat.knowledge.replacedByDeleted',
          'Replaced by an entry that was deleted since'
        )
  }
  const old = entries.find(({ id }) => id === entry.supersedes)
  if (entry.status === 'active') {
    return old?.supersededBy === entry.id
      ? translate(
          'components.chat.knowledge.replaced',
          'It replaced “{{text}}”, which comes back if you reject or delete this one',
          { text: old.text }
        )
      : null
  }
  return old?.status === 'active' || old?.status === 'provisional'
    ? translate('components.chat.knowledge.replaces', 'It would replace “{{text}}”', {
        text: old.text
      })
    : null
}

/** Where an entry came from and what put it in force, one line each. `entries` are the project's. */
export function provenanceWords(
  translate: Translate,
  entry: KnowledgeEntryView,
  entries: readonly KnowledgeEntryView[]
): string[] {
  const { origin, evidence, basis, awaitingCheck, resource, matched, scope } = entry
  const about = [...scope.symbols, ...scope.paths].join(', ')
  return [
    replacementWords(translate, entry, entries),
    origin.by === 'person'
      ? translate('components.chat.knowledge.originPerson', 'Added by you')
      : origin.sameWorkspace
        ? translate('components.chat.knowledge.originAgentHere', 'Proposed by an agent here')
        : translate(
            'components.chat.knowledge.originAgentElsewhere',
            'Proposed by an agent in another workspace of this project'
          ),
    basis === 'approved' && origin.by === 'agent'
      ? translate('components.chat.knowledge.basisApproved', 'Approved by you')
      : null,
    evidence
      ? translate(
          'components.chat.knowledge.basisVerified',
          'The check “{{check}}” failed before the change and passed after it',
          { check: evidence.title }
        )
      : null,
    basis === 'verified'
      ? translate(
          'components.chat.knowledge.wordingUnchecked',
          'The check doesn’t test this wording, which is the agent’s own'
        )
      : null,
    awaitingCheck && entry.status === 'provisional'
      ? translate(
          'components.chat.knowledge.awaitingCheck',
          'Waits for the check {{check}}, or for you',
          { check: awaitingCheck }
        )
      : null,
    resource
      ? [
          translate('components.chat.knowledge.resource', 'From {{label}}, revision {{revision}}', {
            label: resource.provenance.label,
            revision: resource.revision
          }),
          resource.state === 'not-checked'
            ? translate('components.chat.knowledge.sourceNotChecked', 'Its source wasn’t checked')
            : sourceWords(translate, resource.state)
        ].join('. ')
      : null,
    about
      ? translate('components.chat.knowledge.about', 'About {{about}}', { about })
      : translate('components.chat.knowledge.aboutProject', 'About the whole project'),
    matched.length > 0
      ? translate('components.chat.knowledge.matched', 'Fits this chat because of {{matched}}', {
          matched: matched.join(', ')
        })
      : null,
    ...entry.conditions.map((condition) =>
      condition.kind === 'symbol-gone'
        ? translate(
            'components.chat.knowledge.untilSymbolGone',
            'Trusted while {{symbol}} is in {{path}}',
            { symbol: condition.symbol, path: condition.path }
          )
        : translate(
            'components.chat.knowledge.untilFileChanged',
            'Trusted until {{path}} changes',
            { path: condition.path }
          )
    )
  ].filter((line) => line !== null)
}

export function eventWords(translate: Translate, { what, detail }: KnowledgeEvent): string {
  switch (what) {
    case 'proposed':
      return translate('components.chat.knowledge.eventProposed', 'Proposed by an agent')
    case 'added':
      return translate('components.chat.knowledge.eventAdded', 'Added by you')
    case 'verified':
      return translate(
        'components.chat.knowledge.eventVerified',
        'The check {{check}} passed after the change',
        {
          check: detail ?? ''
        }
      )
    case 'approved':
      return translate('components.chat.knowledge.eventApproved', 'Approved by you')
    case 'corrected':
      return translate(
        'components.chat.knowledge.eventCorrected',
        'Corrected by you. Before: “{{before}}”',
        { before: detail ?? '' }
      )
    case 'rejected':
      return translate('components.chat.knowledge.eventRejected', 'Rejected by you')
    case 'superseded':
      return translate('components.chat.knowledge.eventSuperseded', 'Replaced by another entry')
    case 'restored':
      return translate(
        'components.chat.knowledge.eventRestored',
        'Put back, because what replaced it was rejected or deleted'
      )
    case 'confirmed':
      return translate('components.chat.knowledge.eventConfirmed', 'You said it’s still true')
    case 'conflict-reported':
      return translate(
        'components.chat.knowledge.eventConflict',
        'An agent found it goes against {{where}}',
        { where: detail ?? '' }
      )
    case 'source-changed':
      return translate('components.chat.knowledge.eventSource', 'Its source was looked at again')
  }
}

/** Why the agent gets none of it now; null when it may. */
export function offWords(
  translate: Translate,
  { standing, pinnedContext }: Pick<ProjectKnowledgeInspection, 'standing' | 'pinnedContext'>
): string | null {
  if (standing.state === 'off' && standing.reason === 'turned-off') {
    return translate(
      'components.chat.knowledge.turnedOff',
      'Project knowledge is off, so none of it is sent. Turn it on in Settings → Plugins.'
    )
  }
  if (pinnedContext.state === 'off' && pinnedContext.reason === 'turned-off') {
    return translate(
      'components.chat.knowledge.needsPinnedContext',
      'Pinned context carries these entries, so none is sent while it’s off. Turn it on in Settings → Plugins.'
    )
  }
  return [standing, pinnedContext].some(({ state }) => state === 'off' || state === 'unsupported')
    ? translate(
        'components.chat.knowledge.cannotRun',
        'None of it is sent, because the module can’t run with this version of the agent.'
      )
    : null
}

export function knowledgeProblemWords(
  translate: Translate,
  problem: KnowledgeRefusal | 'not-reached'
): string {
  switch (problem) {
    case 'changed':
      return translate(
        'components.chat.context.problemChanged',
        'It changed in the meantime. Check it and try again.'
      )
    case 'cannot-watch':
      return translate(
        'components.chat.knowledge.problemCannotWatch',
        'Quirky can only watch a single file that’s there, not a folder or a pattern.'
      )
    case 'looks-like-credential':
      return translate(
        'components.chat.context.problemCredential',
        'This looks like a password or key, so it wasn’t saved.'
      )
    case 'too-long':
      return translate('components.chat.context.problemTooLong', 'This is too long. Shorten it.')
    case 'not-reached':
      return translate(
        'components.chat.context.problemNotReached',
        'Quirky couldn’t reach this chat’s computer. Try again.'
      )
    case 'looks-like-reasoning':
      return translate(
        'components.chat.knowledge.problemReasoning',
        'This holds an agent’s private reasoning, so it wasn’t saved.'
      )
    case 'full':
      return translate(
        'components.chat.knowledge.problemFull',
        'There’s no room for more entries. Delete some first.'
      )
    case 'known':
      return translate(
        'components.chat.knowledge.problemKnown',
        'There’s already an entry like it.'
      )
    case 'rejected-before':
      return translate(
        'components.chat.knowledge.problemRejectedBefore',
        'You rejected this before. Approve that entry instead.'
      )
    case 'unknown-entry':
      return translate(
        'components.chat.knowledge.problemUnknownEntry',
        'That entry isn’t there any more.'
      )
    case 'no-project':
      return noProjectWords(translate)
    case 'unavailable':
      return translate(
        'components.chat.knowledge.problemUnavailable',
        'Project knowledge can’t be changed right now.'
      )
  }
}

export function noProjectWords(translate: Translate): string {
  return translate(
    'components.chat.knowledge.noProject',
    'Quirky can’t tell which project this chat’s folder belongs to, so it has no project knowledge.'
  )
}
