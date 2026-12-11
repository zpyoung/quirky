import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ListChecks, ShieldQuestion } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { SecuritySurface } from '@/components/ui/security-surface'
import type { AgentJournalApprovalItem } from '../../../../../shared/agent-session-journal-types'
import { translate } from '@/i18n/i18n'
import { NATIVE_CHAT_ROOT_SELECTOR } from '@/lib/native-chat-paste-request'
import { approvalBlockedPathToShow } from '../../../../../shared/agent-session-approval-blocked-path'
import { agentSessionPromptQuestions } from '../../../../../shared/agent-session-question-answer'
import {
  isNewerApprovalSubject,
  isPlanApprovalSubject
} from '../../../../../shared/agent-session-approval-subject'
import { NativeChatStructuredQuestionCard } from '../../native-chat/NativeChatStructuredQuestionCard'
import { useNativeChatPromptButtonKeys } from '../../native-chat/use-native-chat-prompt-card-focus'
import type { StructuredPromptItem } from '../../native-chat/use-structured-agent-session'
import type { RenderItemOf } from '../chat-turns'
import { ChatMarkdown } from '../markdown'
import { useChatTurnEnv } from './chat-turn-env'

type AskItem = RenderItemOf<'approval'> | RenderItemOf<'question'>

function resolvedWords(item: AskItem): string {
  const { resolution } = item.body
  if (resolution.state === 'pending') {
    return translate('components.chat.turn.askWaiting', 'Waiting')
  }
  if (resolution.state === 'cancelled') {
    return translate('components.chat.turn.askDismissed', 'Dismissed')
  }
  const chosen = item.body.options.find((option) => option.id === resolution.selectedOptionId)
  return chosen ? chosen.label : translate('components.chat.turn.askAnswered', 'Answered')
}

function ApprovalCard({ item }: { item: RenderItemOf<'approval'> }): React.JSX.Element {
  const { respond, cancelAsk, markdown } = useChatTurnEnv()
  const [submitting, setSubmitting] = useState(false)
  return (
    <ChatApprovalCard
      body={item.body}
      submitting={submitting}
      focusDefault
      onOpenLink={markdown.onOpenLink}
      onCancel={() => cancelAsk(item)}
      onChoose={(optionId) => {
        setSubmitting(true)
        void respond(item, { kind: 'option', optionId }).finally(() => setSubmitting(false))
      }}
    />
  )
}

export function ChatApprovalCard({
  body,
  heading,
  fallback,
  submitting,
  focusDefault = false,
  onOpenLink,
  onChoose,
  onCancel
}: {
  body: Pick<AgentJournalApprovalItem, 'title' | 'detail' | 'options'> &
    Partial<
      Pick<
        AgentJournalApprovalItem,
        'displayName' | 'description' | 'decisionReason' | 'blockedPath' | 'subject'
      >
    >
  heading?: string
  fallback?: string
  submitting: boolean
  focusDefault?: boolean
  onOpenLink?: React.ComponentProps<typeof ChatMarkdown>['onOpenLink']
  onChoose: (optionId: string) => void
  onCancel?: () => void
}): React.JSX.Element {
  const cardRef = useRef<HTMLDivElement>(null)
  const defaultButton = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const contextId = useId()
  useNativeChatPromptButtonKeys(cardRef)
  useLayoutEffect(() => {
    if (!focusDefault) {
      return
    }
    const card = cardRef.current
    // Enter can take the default from the pane itself, not from a draft or another control.
    if (card && card.closest(NATIVE_CHAT_ROOT_SELECTOR) === card.ownerDocument.activeElement) {
      defaultButton.current?.focus()
    }
  }, [focusDefault])
  const plan = isPlanApprovalSubject(body.subject) ? body.subject : null
  const newer = isNewerApprovalSubject(body.subject)
  const blockedPath = approvalBlockedPathToShow({ ...body, detail: body.detail ?? undefined })
  const hasContext =
    body.description || body.decisionReason || blockedPath || plan || body.detail || newer
  const Icon = plan ? ListChecks : ShieldQuestion

  return (
    <SecuritySurface>
      <Card
        ref={cardRef}
        role="group"
        aria-labelledby={titleId}
        aria-busy={submitting}
        data-chat-ask="approval"
        className="min-w-0 gap-0 border-primary py-0 shadow-xs"
      >
        <header className="flex items-start gap-2 px-4 py-3">
          <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
          <div className="min-w-0">
            {heading && <p className="text-xs text-muted-foreground">{heading}</p>}
            <h3 id={titleId} className="text-sm font-semibold [overflow-wrap:anywhere]">
              {body.displayName ?? body.title}
            </h3>
          </div>
        </header>
        {hasContext ? (
          <div
            id={contextId}
            tabIndex={0}
            className="scrollbar-sleek flex max-h-64 flex-col gap-2 overflow-auto px-4 pb-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {body.description && <p className="[overflow-wrap:anywhere]">{body.description}</p>}
            {body.decisionReason && (
              <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {body.decisionReason}
              </p>
            )}
            {blockedPath && (
              <p className="text-xs [overflow-wrap:anywhere]">
                {translate('components.native-chat.approval.needsAccess', 'Needs access to')}:{' '}
                <span className="font-mono">{blockedPath}</span>
              </p>
            )}
            {plan && onOpenLink ? (
              <>
                <ChatMarkdown text={plan.text} onOpenLink={onOpenLink} />
                {plan.filePath && (
                  <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                    {translate('components.chat.panels.planFile', 'Plan file:')}{' '}
                    <span className="font-mono">{plan.filePath}</span>
                  </p>
                )}
              </>
            ) : body.detail ? (
              <pre className="rounded-md bg-muted px-2 py-1 font-mono text-chat-code whitespace-pre-wrap [overflow-wrap:anywhere]">
                {body.detail}
              </pre>
            ) : null}
            {newer && (
              <p className="text-xs text-muted-foreground">
                {translate(
                  'components.native-chat.approval.needsNewerQuirky',
                  'This request needs a newer version of Quirky.'
                )}
              </p>
            )}
          </div>
        ) : null}
        {fallback && <p className="px-4 pb-3 text-xs text-muted-foreground">{fallback}</p>}
        <footer className="flex flex-wrap gap-2 border-t border-border px-4 py-2">
          {newer ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={submitting}
              onClick={onCancel}
            >
              {translate('components.chat.turn.askCancel', 'Cancel')}
            </Button>
          ) : (
            body.options.map((option, index) => (
              <Button
                key={option.id}
                ref={index === 0 ? defaultButton : undefined}
                type="button"
                size="sm"
                variant={index === 0 && (!heading || option.id !== 'deny') ? 'default' : 'outline'}
                aria-describedby={index === 0 && hasContext ? contextId : undefined}
                disabled={submitting}
                title={option.description}
                className="h-auto min-h-8 whitespace-normal focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => onChoose(option.id)}
              >
                {option.label}
              </Button>
            ))
          )}
        </footer>
      </Card>
    </SecuritySurface>
  )
}

function ChatQuestionCard({ item }: { item: RenderItemOf<'question'> }): React.JSX.Element {
  const { respond, cancelAsk, markdown } = useChatTurnEnv()
  const [submitting, setSubmitting] = useState(false)
  return (
    <div data-chat-ask="question">
      <NativeChatStructuredQuestionCard
        questions={agentSessionPromptQuestions(item.body)}
        isSubmitting={submitting}
        renderQuestion={(text) => (
          <ChatMarkdown
            text={text}
            onOpenLink={markdown.onOpenLink}
            className="[&_p]:my-0 [&_p+p]:mt-2"
          />
        )}
        onAnswer={(response) => {
          setSubmitting(true)
          void respond(item, response).finally(() => setSubmitting(false))
        }}
        onCancel={() => cancelAsk(item)}
      />
    </div>
  )
}

/** Live questions stay by the composer even when their turn is out of view. */
export function ChatQuestionBand({
  prompts
}: {
  prompts: readonly StructuredPromptItem[]
}): React.JSX.Element | null {
  const questions = prompts.filter(
    (item): item is RenderItemOf<'question'> => item.body.kind === 'question'
  )
  if (questions.length === 0) {
    return null
  }
  return (
    <div
      data-chat-prompt-band=""
      className="scrollbar-sleek mx-auto flex max-h-[55vh] w-full max-w-(--chat-content-max-width) flex-col gap-2 overflow-y-auto px-3 pt-2 sm:px-4"
    >
      {questions.map((item) => (
        <ChatQuestionCard key={item.itemId} item={item} />
      ))}
    </div>
  )
}

/** Pending approvals stay in the turn; questions in the transcript are a read-only record. */
export function AskRow({ item }: { item: AskItem }): React.JSX.Element {
  const { answerableAskIds } = useChatTurnEnv()
  const { body } = item
  if (
    body.kind === 'approval' &&
    body.resolution.state === 'pending' &&
    answerableAskIds.has(item.itemId)
  ) {
    return <ApprovalCard item={{ ...item, body }} />
  }
  return (
    <div
      data-chat-ask={body.resolution.state === 'pending' ? 'waiting' : 'resolved'}
      className="flex min-w-0 items-center gap-2 text-xs text-chat-foreground-faint"
    >
      <span className="min-w-0 truncate">
        {body.kind === 'approval' ? (body.displayName ?? body.title) : body.question}
      </span>
      <span className="shrink-0">{resolvedWords(item)}</span>
    </div>
  )
}
