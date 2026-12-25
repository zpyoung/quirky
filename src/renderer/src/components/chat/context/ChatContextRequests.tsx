import type { ReactNode } from 'react'
import { translate } from '@/i18n/i18n'
import type {
  ChatContextBudget,
  ChatContextInspection
} from '../../../../../shared/chat-context/chat-context'
import { partWords, tokenWords } from './chat-context-words'

function Row({ label, children }: { label: string; children: ReactNode }): React.JSX.Element {
  return (
    <div className="flex justify-between gap-3">
      <dt>{label}</dt>
      <dd className="shrink-0 text-right tabular-nums">{children}</dd>
    </div>
  )
}

function overflowWords({
  overflow,
  requiredTokens,
  limitTokens
}: ChatContextBudget): string | null {
  switch (overflow) {
    case 'none':
      return null
    case 'optional':
      return translate(
        'components.chat.context.overflowOptional',
        'Not everything fits. Required entries are sent; optional ones marked “no room” wait.'
      )
    case 'required':
      return translate(
        'components.chat.context.overflowRequired',
        'Required entries alone take about {{required}} of {{limit}} tokens. They’re all sent anyway, optional entries are left out, and less room is left for the work.',
        { required: requiredTokens.toLocaleString(), limit: limitTokens.toLocaleString() }
      )
    case 'too-large':
      return translate(
        'components.chat.context.overflowTooLarge',
        'A required resource is too large to send, so it’s left out. Your required pins are still sent.'
      )
  }
}

/** What the next request is planned to hold, and what the last one was seen to hold. */
export function ChatContextRequests({
  context
}: {
  context: ChatContextInspection
}): React.JSX.Element {
  const { budget, lastRequest, nextDigest, standing } = context
  const overflow = overflowWords(budget)
  const sending = standing.state === 'on' || standing.state === 'waiting'
  return (
    <>
      <section className="space-y-2 text-xs" data-chat-context-next="">
        <h3 className="font-medium text-muted-foreground">
          {translate('components.chat.context.nextRequest', 'Next request (planned)')}
        </h3>
        <dl className="space-y-1 text-muted-foreground">
          <Row label={translate('components.chat.context.pinnedText', 'Pinned text')}>
            {sending
              ? translate(
                  'components.chat.context.pinnedOfLimit',
                  'about {{used}} of {{limit}} tokens',
                  {
                    used: budget.usedTokens.toLocaleString(),
                    limit: budget.limitTokens.toLocaleString()
                  }
                )
              : translate('components.chat.context.nothingSent', 'Nothing is sent')}
          </Row>
          {budget.implementationTokens !== null && budget.verificationTokens !== null ? (
            <>
              <Row label={translate('components.chat.context.forWork', 'Kept free for the work')}>
                {tokenWords(budget.implementationTokens)}
              </Row>
              <Row
                label={translate('components.chat.context.forChecks', 'Kept free for checking it')}
              >
                {tokenWords(budget.verificationTokens)}
              </Row>
            </>
          ) : null}
        </dl>
        {overflow ? (
          <p
            role="status"
            className="rounded-md bg-status-warning-background p-2 text-status-warning-foreground"
          >
            {overflow}
          </p>
        ) : null}
      </section>
      <section className="space-y-2 text-xs" data-chat-context-last={lastRequest?.digest ?? ''}>
        <h3 className="font-medium text-muted-foreground">
          {lastRequest
            ? translate('components.chat.context.lastRequest', 'Last request (checked {{time}})', {
                time: new Date(lastRequest.at).toLocaleTimeString()
              })
            : translate('components.chat.context.noRequest', 'No request has been checked yet')}
        </h3>
        {lastRequest ? (
          <>
            <dl className="space-y-1 text-muted-foreground">
              <Row label={translate('components.chat.context.pinnedText', 'Pinned text')}>
                {tokenWords(lastRequest.parts.pinned)}
              </Row>
              <Row
                label={translate('components.chat.context.partSystem', 'Instructions to the agent')}
              >
                {partWords(lastRequest.parts.system)}
              </Row>
              <Row
                label={
                  lastRequest.tools === null
                    ? translate('components.chat.context.partToolsNone', 'Tools')
                    : translate('components.chat.context.partTools', 'Tools ({{number}})', {
                        number: lastRequest.tools
                      })
                }
              >
                {partWords(lastRequest.parts.tools)}
              </Row>
              <Row label={translate('components.chat.context.partConversation', 'Conversation')}>
                {partWords(lastRequest.parts.conversation)}
              </Row>
            </dl>
            {lastRequest.stale ? (
              <p role="status" className="text-status-warning-foreground">
                {translate(
                  'components.chat.context.stale',
                  'The agent couldn’t reach Quirky, so it used the pins of an earlier request.'
                )}
              </p>
            ) : null}
            {lastRequest.digest !== nextDigest ? (
              <p className="text-muted-foreground">
                {translate(
                  'components.chat.context.planDiffers',
                  'Your pins have changed since this request.'
                )}
              </p>
            ) : null}
          </>
        ) : null}
        <p className="text-muted-foreground">
          {translate(
            'components.chat.context.estimateNote',
            'Token counts are estimates. The check runs just before sending; the agent’s own extensions run after it and could still change the request.'
          )}
        </p>
      </section>
    </>
  )
}
