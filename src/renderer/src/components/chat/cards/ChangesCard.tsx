import { useMemo, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/structured-agent-session-host-capability'
import { readTurnChangesReview } from '../../../../../shared/turn-changes-review'
import { AGENT_SESSION_CHECKLIST_CAPABILITY } from '../../../../../shared/verification-checklist'
import type { RenderItemOf } from '../chat-turns'
import { useChatTurnEnv } from '../turn/chat-turn-env'
import { Card, Delta } from './Card'
import type { CitedPassages } from './cited-patch-lines'
import { TurnBehaviorReview } from './TurnBehaviorReview'
import { fileCountLabel } from './turn-changes-card-labels'
import { TurnChangesCommentBar } from './TurnChangesCommentBar'
import { TurnChangesFileRow } from './TurnChangesFileRow'
import { TurnChangesReviewCard } from './TurnChangesReviewCard'
import { turnCommentKey } from './turn-comment-store'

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
      {item.body.files.length > 0 ? <OlderHostChecksNote /> : null}
    </>
  )
}

/** Only a reviewed turn can be reverted. */
const neverReverted = (): boolean => false

/** Without this, a host that can't judge checks looks like one with nothing to report. */
function OlderHostChecksNote(): React.JSX.Element | null {
  const { target } = useChatTurnEnv()
  const capability = useStructuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_CHECKLIST_CAPABILITY
  )
  return capability === 'unsupported' ? (
    <p className="mt-1 px-1 text-xs text-chat-foreground-faint">
      {translate(
        'components.chat.checks.olderHost',
        'This host’s Quirky is older and can’t check these changes.'
      )}
    </p>
  ) : null
}

function UnreviewedChangesCard({
  item
}: {
  item: RenderItemOf<'turn-changes'>
}): React.JSX.Element {
  const { sessionId, target, hostServesV1ChatMethods, newestChangesTurnId, markdown } =
    useChatTurnEnv()
  const [cited, setCited] = useState<CitedPassages | null>(null)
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
            cited={cited?.path === file.path ? cited : null}
          />
        ))}
      </ul>
      <TurnBehaviorReview
        target={target}
        sessionId={sessionId}
        body={item.body}
        review={undefined}
        automatic={newestChangesTurnId === turnId}
        canShowDiffs={expandable}
        onShowInDiff={setCited}
        onOpenFile={markdown.assets?.openFile}
        isReverted={neverReverted}
        className="mt-1 border-t border-border pt-1.5"
      />
      <TurnChangesCommentBar commentKey={commentKey} />
    </Card>
  )
}
