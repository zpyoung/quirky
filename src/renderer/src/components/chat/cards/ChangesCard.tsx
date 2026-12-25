import { useContext, useMemo } from 'react'
import { translate } from '@/i18n/i18n'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/structured-agent-session-host-capability'
import { readTurnChangesReview } from '../../../../../shared/turn-changes-review'
import { AGENT_SESSION_CHECKLIST_CAPABILITY } from '../../../../../shared/verification-checklist'
import type { RenderItemOf } from '../chat-turns'
import { useChatTurnEnv } from '../turn/chat-turn-env'
import { UncheckedChangesContext } from '../turn/unchecked-changes-context'
import { Card, Delta } from './Card'
import { fileCountLabel } from './turn-changes-card-labels'
import { TurnChangesCommentBar } from './TurnChangesCommentBar'
import { TurnChangesFileRow } from './TurnChangesFileRow'
import { TurnChangesReviewCard } from './TurnChangesReviewCard'
import { turnCommentKey } from './turn-comment-store'
import { useChecklistWaitOver } from './use-checklist-wait-over'

/**
 * What one turn changed. Rows of a git-snapshot card open to the file's patch when the host can
 * serve it; an edit-tools card only names the files. Comments on diff lines wait here until the
 * owner sends them to the agent in one message.
 */
export function ChangesCard({ item }: { item: RenderItemOf<'turn-changes'> }): React.JSX.Element {
  const review = useMemo(() => readTurnChangesReview(item.body.review), [item.body.review])
  return (
    <>
      {review ? (
        <TurnChangesReviewCard item={item} review={review} />
      ) : (
        <UnreviewedChangesCard item={item} />
      )}
      {item.body.files.length > 0 ? <NoVerdictNote item={item} /> : null}
    </>
  )
}

/** Says that these changes have no verdict, which would otherwise look like nothing to report. The
 *  host doesn't say why: the folder can list no checks, or the chat can be older than the list. */
function NoVerdictNote({ item }: { item: RenderItemOf<'turn-changes'> }): React.JSX.Element | null {
  const { target } = useChatTurnEnv()
  const capability = useStructuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_CHECKLIST_CAPABILITY
  )
  const unchecked = useContext(UncheckedChangesContext) === item.itemId
  const judged = useChecklistWaitOver(item.observedAt)
  const words =
    capability === 'unsupported'
      ? translate(
          'components.chat.checks.olderHost',
          'This host’s Quirky is older and can’t check these changes.'
        )
      : capability === 'supported' && unchecked && judged
        ? translate(
            'components.chat.checks.noChecks',
            'No verdict: Quirky hasn’t judged these changes. It judges a turn when the folder lists checks under checks: in quirky.yaml.'
          )
        : null
  return words ? <p className="mt-1 px-1 text-xs text-chat-foreground-faint">{words}</p> : null
}

function UnreviewedChangesCard({
  item
}: {
  item: RenderItemOf<'turn-changes'>
}): React.JSX.Element {
  const { sessionId, hostServesV1ChatMethods } = useChatTurnEnv()
  const { turnId, source, files } = item.body
  const commentKey = turnCommentKey(sessionId, turnId)
  const expandable = source === 'git-tree' && hostServesV1ChatMethods
  const added = files.reduce((sum, file) => sum + (file.added ?? 0), 0)
  const removed = files.reduce((sum, file) => sum + (file.removed ?? 0), 0)
  const known = files.some((file) => file.added !== undefined || file.removed !== undefined)
  return (
    <Card
      label={translate('components.chat.cards.changesLabel', 'Changes')}
      ariaLabel={translate('components.chat.cards.changesAria', 'Changes: {{files}}', {
        files: fileCountLabel(files.length)
      })}
      header={
        <>
          <span className="text-xs text-muted-foreground">{fileCountLabel(files.length)}</span>
          {known && <Delta added={added} removed={removed} />}
        </>
      }
    >
      <ul className="-mx-2 flex flex-col">
        {files.map((file) => (
          <TurnChangesFileRow
            key={file.path}
            file={file}
            turnId={turnId}
            expandable={expandable}
            commentKey={commentKey}
          />
        ))}
      </ul>
      <TurnChangesCommentBar commentKey={commentKey} />
    </Card>
  )
}
