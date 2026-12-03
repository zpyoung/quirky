import { useCallback, useMemo, useState } from 'react'
import { Check, CircleHelp } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  WorkstreamBridgeUnavailableError,
  type WorkstreamMutationMethod,
  type WorkstreamMutationParams
} from '@/fork-workstreams/workstream-mutation-routing'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/lib/ipc-error'
import { useAppStore } from '@/store'
import type {
  Decision,
  DecisionOption,
  DecisionSettlement
} from '../../../../shared/fork-workstreams/workstream-decision-types'
import { sentDecisionBatches } from './workstream-activity-interleave'

const RULE_PRECEDENT_PREFIX = 'rule_'

export type DecisionAnswer = { optionId?: string; text?: string }

/** Wall-clock time of an ISO timestamp, or an empty string when it does not parse. */
export function formatDecisionTime(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

/** The words of a settlement's answer: the chosen option's label, else the free text. */
export function decisionAnswerLabel(
  decision: Decision,
  settlement: DecisionSettlement | null = decision.settlement
): string | null {
  if (!settlement) {
    return null
  }
  const options = decision.presented?.options ?? decision.options
  const option = settlement.optionId ? options.find((o) => o.id === settlement.optionId) : undefined
  return option?.label ?? settlement.text
}

/**
 * Runs one mutation at a time against the host that owns the workstream and keeps its failure as
 * text for the caller to show inline. `run` resolves true when the call succeeded.
 */
export function useWorkstreamMutationAction(workstreamId: string): {
  pending: boolean
  error: string | null
  run: <M extends WorkstreamMutationMethod>(
    method: M,
    params: WorkstreamMutationParams<M>
  ) => Promise<boolean>
} {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const runWorkstreamMutation = useAppStore((state) => state.runWorkstreamMutation)
  const run = useCallback(
    async <M extends WorkstreamMutationMethod>(
      method: M,
      params: WorkstreamMutationParams<M>
    ): Promise<boolean> => {
      setPending(true)
      setError(null)
      try {
        await runWorkstreamMutation(workstreamId, method, params)
        return true
      } catch (caught) {
        setError(
          caught instanceof WorkstreamBridgeUnavailableError
            ? translate(
                'components.fork-workstreams.dashboard.bridgeUnavailable',
                'Quirky can’t reach the workstream service right now.'
              )
            : (readIpcErrorDetail(caught) ??
                (caught instanceof Error ? caught.message : String(caught)))
        )
        return false
      } finally {
        setPending(false)
      }
    },
    [runWorkstreamMutation, workstreamId]
  )
  return { pending, error, run }
}

/** A failed mutation, shown where the action was taken instead of as a toast. */
export function DecisionActionError({ error }: { error: string | null }): React.JSX.Element | null {
  if (error === null) {
    return null
  }
  return (
    <div
      role="alert"
      data-testid="decision-action-error"
      className="flex items-center gap-2 text-sm"
    >
      <Badge variant="destructive">
        {translate('components.fork-workstreams.dashboard.detailFailed', 'Not sent')}
      </Badge>
      <span className="min-w-0 text-destructive">{error}</span>
    </div>
  )
}

/** One button per option, plus a free-text field when `allowText` is set; either sends an answer. */
export function DecisionAnswerControls({
  options,
  allowText,
  disabled,
  onAnswer
}: {
  options: readonly DecisionOption[]
  allowText: boolean
  disabled: boolean
  onAnswer: (answer: DecisionAnswer) => void
}): React.JSX.Element {
  const [text, setText] = useState('')
  const trimmed = text.trim()
  const submitText = (): void => {
    if (trimmed !== '' && !disabled) {
      onAnswer({ text: trimmed })
    }
  }
  return (
    <div className="flex flex-col gap-2" data-testid="decision-answer-controls">
      {options.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {options.map((option) => (
            <Button
              key={option.id}
              type="button"
              variant="outline"
              size="xs"
              disabled={disabled}
              title={option.description}
              onClick={() => onAnswer({ optionId: option.id })}
            >
              {option.label}
            </Button>
          ))}
        </div>
      ) : null}
      {allowText ? (
        <div className="flex items-center gap-1.5">
          <Input
            value={text}
            disabled={disabled}
            className="min-w-0 flex-1"
            aria-label={translate(
              'components.fork-workstreams.dashboard.detailTextPlaceholder',
              'Or type a different answer'
            )}
            placeholder={translate(
              'components.fork-workstreams.dashboard.detailTextPlaceholder',
              'Or type a different answer'
            )}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                submitText()
              }
            }}
          />
          <Button
            type="button"
            size="sm"
            disabled={disabled || trimmed === ''}
            onClick={submitText}
          >
            {translate('components.fork-workstreams.dashboard.detailSend', 'Send')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

function settledByLiaisonLabel(decision: Decision): string {
  const time = formatDecisionTime(decision.settlement?.at ?? decision.updatedAt)
  return decision.settlement?.precedentId?.startsWith(RULE_PRECEDENT_PREFIX)
    ? translate(
        'components.fork-workstreams.dashboard.settledByLiaisonRule',
        'liaison · from your rule {{time}}',
        { time }
      )
    : translate(
        'components.fork-workstreams.dashboard.settledByLiaison',
        'liaison · from your answer {{time}}',
        { time }
      )
}

/**
 * The liaison-settled decisions this batch's row reports: those settled since the previous batch
 * was sent, up to this batch. The latest batch also takes anything settled after it.
 */
export function settledForYouInBatch(decisions: readonly Decision[], batchId: string): Decision[] {
  const batches = sentDecisionBatches(decisions)
  const index = batches.findIndex((batch) => batch.batchId === batchId)
  if (index === -1) {
    return []
  }
  const from = index > 0 ? Date.parse(batches[index - 1].sentAt) : Number.NEGATIVE_INFINITY
  const to =
    index < batches.length - 1 ? Date.parse(batches[index].sentAt) : Number.POSITIVE_INFINITY
  return decisions
    .flatMap((decision) => {
      const settlement = decision.settlement
      if (decision.state !== 'settled' || settlement?.by !== 'liaison') {
        return []
      }
      const at = Date.parse(settlement.at)
      return at > from && at <= to ? [{ decision, at }] : []
    })
    .sort((a, b) => a.at - b.at || a.decision.number - b.decision.number)
    .map(({ decision }) => decision)
}

function SettledForYouLine({
  decision,
  onOpenDetail
}: {
  decision: Decision
  onOpenDetail: () => void
}): React.JSX.Element {
  const answer = decisionAnswerLabel(decision)
  return (
    <div
      role="status"
      data-testid="settled-for-you-line"
      className="flex min-w-0 items-center gap-2 text-xs text-chat-foreground-faint"
    >
      <Check aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
      <span className="min-w-0 truncate">
        <b className="font-semibold text-chat-foreground">
          {translate('components.fork-workstreams.dashboard.batchSettledForYou', 'Settled for you')}
        </b>
        {` · ${decision.presented?.question ?? decision.question}`}
        {answer
          ? ` ${translate('components.fork-workstreams.dashboard.settledAnswer', '→ {{answer}}', { answer })}`
          : ''}
        {` · ${settledByLiaisonLabel(decision)}`}
      </span>
      <Button type="button" variant="link" size="xs" onClick={onOpenDetail}>
        {translate('components.fork-workstreams.dashboard.details', 'Details')}
      </Button>
    </div>
  )
}

function WaitingDecision({
  decision,
  index,
  disabled,
  onAnswer,
  onOpenDetail
}: {
  decision: Decision
  index: number
  disabled: boolean
  onAnswer: (decision: Decision, answer: DecisionAnswer) => void
  onOpenDetail: () => void
}): React.JSX.Element {
  const shown = decision.presented ?? { question: decision.question, options: decision.options }
  return (
    <div data-testid="batch-decision" className="flex flex-col gap-1.5">
      <div className="flex items-start gap-2">
        <span className="min-w-0 flex-1 font-medium">{`${index + 1}. ${shown.question}`}</span>
        {decision.floor !== null ? (
          <Badge variant="outline">
            {translate(
              'components.fork-workstreams.dashboard.detailFloorBadge',
              'Always comes to you'
            )}
          </Badge>
        ) : null}
        <Button type="button" variant="link" size="xs" onClick={onOpenDetail}>
          {translate('components.fork-workstreams.dashboard.details', 'Details')}
        </Button>
      </div>
      <DecisionAnswerControls
        options={shown.options}
        allowText={shown.options.length === 0}
        disabled={disabled}
        onAnswer={(answer) => onAnswer(decision, answer)}
      />
    </div>
  )
}

/**
 * A sent decision batch in the liaison's chat: the decisions that still need you, each answerable
 * in place, then quiet lines for what the liaison settled for you since the previous batch.
 */
export function WorkstreamDecisionBatchRow({
  workstreamId,
  batchId
}: {
  workstreamId: string
  batchId: string
}): React.JSX.Element | null {
  const decisions = useAppStore((state) => state.workstreamsById[workstreamId]?.decisions)
  const openDecisionDetail = useAppStore((state) => state.openDecisionDetail)
  const action = useWorkstreamMutationAction(workstreamId)
  const { waiting, settledForYou } = useMemo(
    () => ({
      waiting: (decisions ?? [])
        .filter((decision) => decision.batchId === batchId && decision.state === 'waiting-on-you')
        .sort((a, b) => a.number - b.number),
      settledForYou: settledForYouInBatch(decisions ?? [], batchId)
    }),
    [decisions, batchId]
  )
  if (waiting.length === 0 && settledForYou.length === 0) {
    return null
  }
  const answer = (decision: Decision, value: DecisionAnswer): void => {
    void action.run('decisionAnswer', { id: workstreamId, decisionId: decision.id, ...value })
  }
  return (
    <div
      data-chat-row="workstream-decision-batch"
      data-testid="decision-batch-row"
      className="flex min-w-0 flex-col gap-2"
    >
      {waiting.length > 0 ? (
        <section
          data-testid="decision-batch"
          className="flex flex-col gap-3 rounded-lg border border-border bg-card px-3 py-2 text-sm"
        >
          <h3 className="flex items-center gap-2 font-semibold">
            <CircleHelp aria-hidden="true" className="size-4 shrink-0 text-primary" />
            {translate(
              'components.fork-workstreams.dashboard.batchNeedYou',
              '{{count}} decisions need you',
              { count: waiting.length }
            )}
          </h3>
          {waiting.map((decision, index) => (
            <WaitingDecision
              key={decision.id}
              decision={decision}
              index={index}
              disabled={action.pending}
              onAnswer={answer}
              onOpenDetail={() => openDecisionDetail(workstreamId, decision.id)}
            />
          ))}
          <DecisionActionError error={action.error} />
        </section>
      ) : null}
      {settledForYou.map((decision) => (
        <SettledForYouLine
          key={decision.id}
          decision={decision}
          onOpenDetail={() => openDecisionDetail(workstreamId, decision.id)}
        />
      ))}
    </div>
  )
}
