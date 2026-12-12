import { useId, useLayoutEffect, useRef, useState } from 'react'
import {
  Check,
  ListChecks,
  ShieldCheck,
  ShieldOff,
  ShieldQuestion,
  ShieldX,
  type LucideIcon
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { SecuritySurface } from '@/components/ui/security-surface'
import { translate } from '@/i18n/i18n'
import { NATIVE_CHAT_ROOT_SELECTOR } from '@/lib/native-chat-paste-request'
import { approvalBlockedPathToShow } from '../../../../../shared/agent-session-approval-blocked-path'
import { agentSessionPromptQuestions } from '../../../../../shared/agent-session-question-answer'
import {
  isNewerApprovalSubject,
  isPlanApprovalSubject
} from '../../../../../shared/agent-session-approval-subject'
import {
  NATIVE_CHAT_RECEIPT_COPY,
  nativeChatApprovalSubject,
  nativeChatReceiptChoices
} from '../../../../../shared/native-chat-resolution-receipt'
import { nativeChatApprovalDecision } from '../../../../../shared/native-chat-work-run-steps'
import { cn } from '@/lib/utils'
import { useChatFindStepReveal } from '../chat-find-reveal'
import { NativeChatStructuredQuestionCard } from '../../native-chat/NativeChatStructuredQuestionCard'
import { useNativeChatPromptButtonKeys } from '../../native-chat/use-native-chat-prompt-card-focus'
import type { StructuredPromptItem } from '../../native-chat/use-structured-agent-session'
import type { RenderItemOf } from '../chat-turns'
import { ChatMarkdown } from '../markdown'
import { useChatTurnEnv } from './chat-turn-env'

type AskItem = RenderItemOf<'approval'> | RenderItemOf<'question'>

/** A prompt the owner could not send an answer to keeps its controls and says so. */
function SendFailed(): React.JSX.Element {
  return (
    <p role="alert" className="text-xs text-destructive">
      {translate('components.chat.turn.askSendFailed', "Couldn't send. Try again.")}
    </p>
  )
}

/** Runs `send` once at a time, and records a refusal so the controls stay for a retry. The
 *  controls themselves stay until the host's resolved revision removes the prompt. */
function useAnswer(): {
  submitting: boolean
  failed: boolean
  answer: (send: () => Promise<unknown>) => void
} {
  const [submitting, setSubmitting] = useState(false)
  const [failed, setFailed] = useState(false)
  return {
    submitting,
    failed,
    answer: (send) => {
      setSubmitting(true)
      setFailed(false)
      void send()
        .then((result) => setFailed(result === null || result === false))
        .catch(() => setFailed(true))
        .finally(() => setSubmitting(false))
    }
  }
}

function ApprovalCard({ item }: { item: RenderItemOf<'approval'> }): React.JSX.Element {
  const { respond, cancelAsk, markdown } = useChatTurnEnv()
  const { submitting, failed, answer } = useAnswer()
  const cardRef = useRef<HTMLDivElement>(null)
  const defaultButton = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const contextId = useId()
  useNativeChatPromptButtonKeys(cardRef)
  useLayoutEffect(() => {
    const card = cardRef.current
    // Enter can take the default from the pane itself, not from a draft or another control.
    if (card && card.closest(NATIVE_CHAT_ROOT_SELECTOR) === card.ownerDocument.activeElement) {
      defaultButton.current?.focus()
    }
  }, [])
  const { body } = item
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
          <h3 id={titleId} className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">
            {body.displayName ?? body.title}
          </h3>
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
            {plan ? (
              <>
                <ChatMarkdown text={plan.text} onOpenLink={markdown.onOpenLink} />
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
        <footer className="flex flex-wrap gap-2 border-t border-border px-4 py-2">
          {newer ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={submitting}
              onClick={() => cancelAsk(item)}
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
                variant={index === 0 ? 'default' : 'outline'}
                aria-describedby={index === 0 && hasContext ? contextId : undefined}
                disabled={submitting}
                title={option.description}
                className="h-auto min-h-8 whitespace-normal focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => answer(() => respond(item, { kind: 'option', optionId: option.id }))}
              >
                {option.label}
              </Button>
            ))
          )}
          {failed ? <SendFailed /> : null}
        </footer>
      </Card>
    </SecuritySurface>
  )
}

function ChatQuestionCard({ item }: { item: RenderItemOf<'question'> }): React.JSX.Element {
  const { respond, cancelAsk, markdown } = useChatTurnEnv()
  const { submitting, failed, answer } = useAnswer()
  return (
    <div data-chat-ask="question" className="flex flex-col gap-1">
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
        onAnswer={(response) => answer(() => respond(item, response))}
        onCancel={() => cancelAsk(item)}
      />
      {failed ? <SendFailed /> : null}
    </div>
  )
}

/**
 * Every open question and approval, above the composer in the host's queue order, and nowhere
 * else: the transcript gets only their receipts. An approval a plan panel answers stays there.
 */
export function ChatQuestionBand({
  prompts,
  planApprovalIds
}: {
  prompts: readonly StructuredPromptItem[]
  /** Approvals the plan panel answers beside its plan. */
  planApprovalIds?: ReadonlySet<string>
}): React.JSX.Element | null {
  const shown = prompts.filter((item) => !planApprovalIds?.has(item.itemId))
  if (shown.length === 0) {
    return null
  }
  return (
    <div
      data-chat-prompt-band=""
      className="scrollbar-sleek mx-auto flex max-h-[55vh] w-full max-w-(--chat-content-max-width) flex-col gap-2 overflow-y-auto px-3 pt-2 sm:px-4"
    >
      {shown.map((item) => {
        const { body } = item
        return (
          <div key={item.itemId} data-chat-prompt-id={item.itemId}>
            {body.kind === 'approval' ? (
              <ApprovalCard item={{ ...item, body }} />
            ) : (
              <ChatQuestionCard item={{ ...item, body }} />
            )}
          </div>
        )
      })}
    </div>
  )
}

function receiptOutcome(resolution: AskItem['body']['resolution']): string | null {
  const cancelled = resolution.state === 'cancelled'
  if (resolution.resolvedBy === null) {
    return cancelled ? translate('components.chat.turn.askCancelled', 'Cancelled') : null
  }
  return cancelled
    ? translate('components.chat.turn.askCancelledOn', NATIVE_CHAT_RECEIPT_COPY.cancelledBy, {
        device: resolution.resolvedBy
      })
    : translate('components.chat.turn.askAnsweredOn', NATIVE_CHAT_RECEIPT_COPY.resolver, {
        device: resolution.resolvedBy
      })
}

/** The word an approval receipt leads with: which way it went, or the option picked. */
export function approvalReceiptWord(body: RenderItemOf<'approval'>['body']): string {
  switch (nativeChatApprovalDecision(body)) {
    case 'allowed':
      return translate('components.chat.turn.askAllowed', 'Allowed')
    case 'denied':
      return translate('components.chat.turn.askDenied', 'Denied')
    case 'cancelled':
      return translate('components.chat.turn.askCancelled', 'Cancelled')
    case 'other':
      return (
        body.options.find((option) => option.id === body.resolution.selectedOptionId)?.label ??
        translate('components.chat.turn.askAnswered', 'Answered')
      )
  }
}

/** An answered or cancelled approval as a step of the run that asked: which way it went, then
 *  what it was for. A cancellation says so and never reads as a denial. */
function ApprovalReceipt({ item }: { item: RenderItemOf<'approval'> }): React.JSX.Element {
  const { body } = item
  const decision = nativeChatApprovalDecision(body)
  const [Icon, tone]: [LucideIcon, string] =
    decision === 'allowed'
      ? [ShieldCheck, 'text-agent-done']
      : decision === 'denied'
        ? [ShieldX, 'text-agent-failed']
        : decision === 'cancelled'
          ? [ShieldOff, 'text-chat-foreground-faint']
          : [ShieldQuestion, 'text-chat-foreground-faint']
  const word = approvalReceiptWord(body)
  const subject = nativeChatApprovalSubject(body)
  // While find shows this receipt, its truncated subject unwraps so the active hit is visible.
  const findRevealed = useChatFindStepReveal()
  const outcome = receiptOutcome(body.resolution)
  return (
    <div
      data-chat-ask="resolved"
      data-approval-decision={decision}
      data-state={findRevealed ? 'find-revealed' : undefined}
      className="flex min-w-0 items-center gap-2 text-xs text-chat-foreground-faint"
      title={outcome ?? undefined}
    >
      <Icon aria-hidden="true" className={cn('size-3.5 shrink-0', tone)} />
      <span data-chat-find-field="decision" className="shrink-0 text-chat-foreground">
        {word}
      </span>
      <span aria-hidden="true">·</span>
      <span
        data-chat-find-field="subject"
        className={cn('min-w-0 font-mono', findRevealed ? '[overflow-wrap:anywhere]' : 'truncate')}
      >
        {subject}
      </span>
    </div>
  )
}

/** An answered or cancelled question as the agent's bubble: each question with its options
 *  numbered, every pick checked, and any typed answer below them. */
function QuestionReceipt({ item }: { item: RenderItemOf<'question'> }): React.JSX.Element {
  const { markdown } = useChatTurnEnv()
  const { body } = item
  const choices = nativeChatReceiptChoices(body)
  const outcome = receiptOutcome(body.resolution)
  return (
    <div
      data-chat-ask="resolved"
      data-chat-bubble="agent"
      className="flex max-w-full min-w-0 flex-col gap-2 self-start rounded-xl bg-chat-agent-surface px-3.5 py-2.5 text-sm"
    >
      {choices.map((choice) => (
        <div key={choice.id} className="flex min-w-0 flex-col gap-1">
          <ChatMarkdown
            text={choice.question}
            onOpenLink={markdown.onOpenLink}
            className="[&_p]:my-0 [&_p+p]:mt-2"
          />
          <ol className="flex flex-col gap-0.5">
            {choice.options.map((option) => (
              <li
                key={option.number}
                data-selected={option.selected || undefined}
                className={cn(
                  'flex min-w-0 items-start gap-2 rounded-md px-2 py-1 text-chat-foreground',
                  option.selected && 'bg-chat-user-surface text-chat-foreground-strong'
                )}
              >
                <span className="w-4 shrink-0 text-right tabular-nums text-chat-foreground-faint">
                  {option.number}.
                </span>
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{option.label}</span>
                {option.selected ? (
                  <Check
                    aria-label={translate('components.chat.turn.askPicked', 'Picked')}
                    className="mt-0.5 size-3.5 shrink-0 text-primary"
                  />
                ) : null}
              </li>
            ))}
          </ol>
          {choice.other !== null ? (
            <p className="border-l border-border pl-2 [overflow-wrap:anywhere]">
              {choice.other === ''
                ? translate(
                    'components.chat.turn.askEmptyAnswer',
                    NATIVE_CHAT_RECEIPT_COPY.emptyAnswer
                  )
                : choice.other}
            </p>
          ) : null}
          {choice.unreadable ? (
            <p className="text-xs text-chat-foreground-faint">
              {translate(
                'components.chat.turn.askUnavailable',
                NATIVE_CHAT_RECEIPT_COPY.unavailable
              )}
            </p>
          ) : null}
        </div>
      ))}
      {outcome ? <p className="text-xs text-chat-foreground-faint">{outcome}</p> : null}
    </div>
  )
}

/** A prompt's receipt where it was asked. An open prompt draws nothing here: it waits in the band
 *  above the composer until the host accepts an answer. */
export function AskRow({ item }: { item: AskItem }): React.JSX.Element | null {
  const { body } = item
  if (body.resolution.state === 'pending') {
    return null
  }
  return body.kind === 'approval' ? (
    <ApprovalReceipt item={{ ...item, body }} />
  ) : (
    <QuestionReceipt item={{ ...item, body }} />
  )
}
