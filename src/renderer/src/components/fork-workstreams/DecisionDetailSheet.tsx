import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle
} from '@/components/ui/sheet'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type {
  Decision,
  DecisionOption,
  DecisionSettlement,
  StandingRule
} from '../../../../shared/fork-workstreams/workstream-decision-types'
import type { Workstream } from '../../../../shared/fork-workstreams/workstream-types'
import {
  DecisionActionError,
  DecisionAnswerControls,
  decisionAnswerLabel,
  formatDecisionTime,
  isWithdrawnDecision,
  withdrawnDecisionLabel,
  useWorkstreamMutationAction,
  type DecisionAnswer
} from './WorkstreamDecisionBatchRow'

const NO_WORKER_LABELS: readonly string[] = []

type Precedent =
  | { kind: 'decision'; decision: Decision; retired: boolean }
  | { kind: 'rule'; rule: StandingRule; retired: boolean }

function findPrecedent(workstream: Workstream, precedentId: string | null): Precedent | null {
  if (precedentId === null) {
    return null
  }
  const decision = (workstream.decisions ?? []).find((candidate) => candidate.id === precedentId)
  if (decision) {
    return { kind: 'decision', decision, retired: decision.retired }
  }
  const rule = (workstream.rules ?? []).find((candidate) => candidate.id === precedentId)
  return rule ? { kind: 'rule', rule, retired: rule.removedAt !== null } : null
}

function whoLabel(settlement: DecisionSettlement): string {
  return settlement.by === 'liaison'
    ? translate('components.fork-workstreams.dashboard.detailWhoLiaison', 'Liaison')
    : translate('components.fork-workstreams.dashboard.detailWhoYou', 'You')
}

function retiredText(): string {
  return translate(
    'components.fork-workstreams.dashboard.detailRetired',
    'Retired; won’t be reused'
  )
}

function Fact({
  label,
  children
}: {
  label: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  )
}

function PrecedentValue({
  workstreamId,
  precedent,
  showRetired
}: {
  workstreamId: string
  precedent: Precedent
  showRetired: boolean
}): React.JSX.Element {
  const openDecisionDetail = useAppStore((state) => state.openDecisionDetail)
  const retired = showRetired && precedent.retired ? ` · ${retiredText()}` : ''
  if (precedent.kind === 'rule') {
    return (
      <span data-testid="decision-precedent">
        {translate('components.fork-workstreams.dashboard.detailPrecedentRule', 'Rule: {{text}}', {
          text: precedent.rule.text
        })}
        {retired}
      </span>
    )
  }
  const { decision } = precedent
  const time = formatDecisionTime(decision.settlement?.at ?? decision.updatedAt)
  return (
    <span data-testid="decision-precedent">
      <Button
        type="button"
        variant="link"
        size="xs"
        onClick={() => openDecisionDetail(workstreamId, decision.id)}
      >
        {translate(
          'components.fork-workstreams.dashboard.detailPrecedentDecision',
          'Decision #{{number}}, your answer at {{time}}',
          { number: decision.number, time }
        )}
      </Button>
      {retired}
    </span>
  )
}

function WithdrawnSection({ settlement }: { settlement: DecisionSettlement }): React.JSX.Element {
  return (
    <section
      data-testid="decision-settlement"
      data-withdrawn="true"
      className="flex flex-col gap-1 rounded-lg border border-border/50 p-3 text-sm"
    >
      <h3 className="font-semibold">{withdrawnDecisionLabel()}</h3>
      <p className="text-muted-foreground">
        {translate(
          'components.fork-workstreams.dashboard.detailWithdrawnAt',
          'Withdrawn at {{time}}',
          {
            time: formatDecisionTime(settlement.at)
          }
        )}
      </p>
    </section>
  )
}

function SettlementSection({
  workstream,
  decision,
  settlement
}: {
  workstream: Workstream
  decision: Decision
  settlement: DecisionSettlement
}): React.JSX.Element {
  const time = formatDecisionTime(settlement.at)
  const precedent = findPrecedent(workstream, settlement.precedentId)
  const replaced = settlement.reopened ? decision.history.at(-1) : undefined
  const replacedPrecedent = replaced ? findPrecedent(workstream, replaced.precedentId) : null
  return (
    <section
      data-testid="decision-settlement"
      data-reopened={settlement.reopened ? 'true' : 'false'}
      className="flex flex-col gap-2 rounded-lg border border-border/50 p-3 text-sm"
    >
      <h3 className="font-semibold">
        {settlement.reopened
          ? translate('components.fork-workstreams.dashboard.detailNewAnswer', 'Your new answer')
          : translate('components.fork-workstreams.dashboard.detailSettled', 'Settled')}
      </h3>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <Fact label={translate('components.fork-workstreams.dashboard.detailAnswer', 'Answer')}>
          {decisionAnswerLabel(decision, settlement)}
        </Fact>
        <Fact
          label={translate('components.fork-workstreams.dashboard.detailSettledBy', 'Settled by')}
        >
          {settlement.by === 'liaison'
            ? translate(
                'components.fork-workstreams.dashboard.detailByLiaison',
                'Liaison, {{time}}',
                {
                  time
                }
              )
            : translate('components.fork-workstreams.dashboard.detailByYou', 'You, {{time}}', {
                time
              })}
        </Fact>
        {precedent ? (
          <Fact
            label={translate('components.fork-workstreams.dashboard.detailPrecedent', 'Precedent')}
          >
            <PrecedentValue workstreamId={workstream.id} precedent={precedent} showRetired />
          </Fact>
        ) : null}
        {replaced ? (
          <Fact
            label={translate('components.fork-workstreams.dashboard.detailReplaces', 'Replaces')}
          >
            {`${decisionAnswerLabel(decision, replaced) ?? ''} (${whoLabel(replaced)})`}
          </Fact>
        ) : null}
        {replacedPrecedent ? (
          <Fact
            label={
              replacedPrecedent.kind === 'decision'
                ? translate(
                    'components.fork-workstreams.dashboard.detailPrecedentNumbered',
                    'Precedent #{{number}}',
                    { number: replacedPrecedent.decision.number }
                  )
                : translate('components.fork-workstreams.dashboard.detailPrecedent', 'Precedent')
            }
          >
            {replacedPrecedent.kind === 'rule'
              ? translate(
                  'components.fork-workstreams.dashboard.detailPrecedentRule',
                  'Rule: {{text}}',
                  { text: replacedPrecedent.rule.text }
                )
              : null}
            {replacedPrecedent.kind === 'rule' && replacedPrecedent.retired ? ' · ' : null}
            {replacedPrecedent.retired ? retiredText() : null}
          </Fact>
        ) : null}
      </dl>
    </section>
  )
}

function ThreadSection({ decision }: { decision: Decision }): React.JSX.Element {
  const settlements = decision.settlement ? [...decision.history, decision.settlement] : []
  return (
    <section
      data-testid="decision-thread"
      className="flex flex-col gap-1 rounded-lg border border-border/50 p-3 text-sm"
    >
      <h3 className="font-semibold">
        {translate('components.fork-workstreams.dashboard.detailThread', 'Thread')}
      </h3>
      <ol className="flex flex-col gap-1 text-muted-foreground">
        <li>
          {translate(
            'components.fork-workstreams.dashboard.detailThreadRequested',
            '{{time}} · Requested',
            { time: formatDecisionTime(decision.createdAt) }
          )}
        </li>
        {settlements.map((settlement, index) => {
          const time = formatDecisionTime(settlement.at)
          const answer = decisionAnswerLabel(decision, settlement) ?? ''
          return (
            <li key={`${settlement.at}-${index}`} data-testid="decision-thread-entry">
              {settlement === decision.settlement && isWithdrawnDecision(decision)
                ? translate(
                    'components.fork-workstreams.dashboard.detailThreadWithdrawn',
                    '{{time}} · Withdrawn — the worker resolved it',
                    { time }
                  )
                : settlement.reopened
                  ? translate(
                      'components.fork-workstreams.dashboard.detailThreadReopened',
                      '{{time}} · You reopened and answered “{{answer}}”',
                      { time, answer }
                    )
                  : translate(
                      'components.fork-workstreams.dashboard.detailThreadAnswered',
                      '{{time}} · {{who}} answered “{{answer}}”',
                      { time, who: whoLabel(settlement), answer }
                    )}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

function ReopenSection({
  workstreamId,
  decision
}: {
  workstreamId: string
  decision: Decision
}): React.JSX.Element {
  const [choosing, setChoosing] = useState(false)
  const action = useWorkstreamMutationAction(workstreamId)
  const shown = decision.presented ?? { question: decision.question, options: decision.options }
  const reopen = (answer: DecisionAnswer): void => {
    void action
      .run('decisionReopen', { id: workstreamId, decisionId: decision.id, ...answer })
      .then((ok) => {
        if (ok) {
          setChoosing(false)
        }
      })
  }
  return (
    <section data-testid="decision-reopen" className="flex flex-col gap-2 text-sm">
      {choosing ? (
        <>
          <p className="text-muted-foreground">
            {translate(
              'components.fork-workstreams.dashboard.detailReopenPrompt',
              'Pick a new answer. The liaison sends a correction to the orchestrator.'
            )}
          </p>
          <DecisionAnswerControls
            options={shown.options}
            allowText
            disabled={action.pending}
            onAnswer={reopen}
          />
        </>
      ) : (
        <div>
          <Button type="button" variant="outline" onClick={() => setChoosing(true)}>
            {translate('components.fork-workstreams.dashboard.detailReopen', 'Reopen')}
          </Button>
        </div>
      )}
      <DecisionActionError error={action.error} />
    </section>
  )
}

function WaitingSection({
  workstreamId,
  decision
}: {
  workstreamId: string
  decision: Decision
}): React.JSX.Element {
  const action = useWorkstreamMutationAction(workstreamId)
  const shown = decision.presented ?? { question: decision.question, options: decision.options }
  return (
    <section data-testid="decision-waiting" className="flex flex-col gap-2 text-sm">
      <h3 className="font-semibold">
        {translate('components.fork-workstreams.dashboard.detailYourAnswer', 'Your answer')}
      </h3>
      <DecisionAnswerControls
        options={shown.options}
        allowText={shown.options.length === 0}
        disabled={action.pending}
        onAnswer={(answer) => {
          void action.run('decisionAnswer', {
            id: workstreamId,
            decisionId: decision.id,
            ...answer
          })
        }}
      />
      <DecisionActionError error={action.error} />
    </section>
  )
}

function floorReason(decision: Decision): string {
  return decision.floor === 'irreversible'
    ? translate('components.fork-workstreams.dashboard.detailIrreversible', 'Marked irreversible')
    : translate('components.fork-workstreams.dashboard.detailChangesScope', 'Changes scope')
}

function OptionList({ options }: { options: readonly DecisionOption[] }): React.JSX.Element | null {
  if (options.length === 0) {
    return null
  }
  return (
    <ul className="flex flex-col gap-1 text-muted-foreground">
      {options.map((option) => (
        <li key={option.id}>
          <span className="text-foreground">{option.label}</span>
          {option.description ? ` · ${option.description}` : null}
        </li>
      ))}
    </ul>
  )
}

/** The bordered block a detail sheet opens with: what was asked. */
export function DetailRequestFrame({
  testId,
  children
}: {
  testId: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section
      data-testid={testId}
      className="flex flex-col gap-2 rounded-lg border border-border/50 p-3 text-sm"
    >
      {children}
    </section>
  )
}

/** Why something always comes to you, as a badge with one line under it. */
export function DetailFloorNotice({
  testId,
  badge,
  note
}: {
  testId: string
  badge: string
  note: string
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1">
      <Badge variant="secondary" data-testid={testId} className="self-start">
        {badge}
      </Badge>
      <p className="text-muted-foreground">{note}</p>
    </div>
  )
}

function RequestSection({
  workstream,
  decision,
  workerLabels
}: {
  workstream: Workstream
  decision: Decision
  workerLabels: readonly string[]
}): React.JSX.Element {
  const { presented } = decision
  const refs = [
    ...workstream.todos
      .filter((todo) => decision.refs.todoIds.includes(todo.id))
      .map((todo) => todo.text),
    ...workerLabels
  ]
  const waiting = decision.state === 'waiting-on-you'
  return (
    <DetailRequestFrame testId="decision-request">
      {presented ? (
        <div data-testid="decision-request-original" className="flex flex-col gap-1">
          <h3 className="font-semibold">
            {translate(
              'components.fork-workstreams.dashboard.detailOriginalRequest',
              'Original request'
            )}
          </h3>
          <p className="font-medium">{decision.question}</p>
          <OptionList options={decision.options} />
        </div>
      ) : null}
      <div data-testid="decision-request-presented" className="flex flex-col gap-1">
        {presented ? (
          <h3 className="font-semibold">
            {translate(
              'components.fork-workstreams.dashboard.detailPresentedRequest',
              'As presented to you'
            )}
          </h3>
        ) : null}
        <p className="font-medium">{presented?.question ?? decision.question}</p>
        {waiting ? null : <OptionList options={presented?.options ?? decision.options} />}
      </div>
      {decision.floor !== null ? (
        <DetailFloorNotice
          testId="decision-floor-badge"
          badge={`${translate(
            'components.fork-workstreams.dashboard.detailFloorBadge',
            'Always comes to you'
          )} · ${floorReason(decision)}`}
          note={translate(
            'components.fork-workstreams.dashboard.detailFloorNote',
            'The liaison can’t settle this, even with precedent.'
          )}
        />
      ) : null}
      {refs.length > 0 ? (
        <p className="text-muted-foreground">
          {translate('components.fork-workstreams.dashboard.detailRefs', 'Refers to {{items}}', {
            items: refs.join(', ')
          })}
        </p>
      ) : null}
    </DetailRequestFrame>
  )
}

/**
 * One decision's full record in a sheet over the dashboard: the request, who settled it and on what
 * precedent, Reopen, and the thread of answers. A decision waiting on you is answered here too.
 */
export function DecisionDetailSheet({
  workstreamId,
  decisionId,
  workerLabels = NO_WORKER_LABELS,
  onClose
}: {
  workstreamId: string
  decisionId: string
  workerLabels?: readonly string[]
  onClose: () => void
}): React.JSX.Element {
  const workstream = useAppStore((state) => state.workstreamsById[workstreamId])
  const decision = workstream?.decisions?.find((candidate) => candidate.id === decisionId)
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      <SheetContent side="right" data-testid="decision-detail-sheet">
        <SheetHeader>
          <SheetTitle>
            {decision
              ? translate(
                  'components.fork-workstreams.dashboard.detailTitle',
                  'Decision #{{number}}',
                  {
                    number: decision.number
                  }
                )
              : translate('components.fork-workstreams.dashboard.decisionsTitle', 'Decisions')}
          </SheetTitle>
          <SheetDescription>
            {decision?.source.kind === 'worker-escalation'
              ? translate('components.fork-workstreams.dashboard.detailFromWorker', 'From a worker')
              : decision
                ? translate(
                    'components.fork-workstreams.dashboard.detailFromOrchestrator',
                    'From the orchestrator'
                  )
                : translate(
                    'components.fork-workstreams.dashboard.detailNotFound',
                    'This decision is no longer in the ledger.'
                  )}
          </SheetDescription>
        </SheetHeader>
        {workstream && decision ? (
          <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-4 pb-4">
            <RequestSection
              workstream={workstream}
              decision={decision}
              workerLabels={workerLabels}
            />
            {decision.state === 'waiting-on-you' ? (
              <WaitingSection workstreamId={workstream.id} decision={decision} />
            ) : null}
            {decision.state === 'awaiting-liaison' ? (
              <p className="text-sm text-muted-foreground">
                {translate(
                  'components.fork-workstreams.dashboard.detailAwaitingLiaison',
                  'The liaison is deciding whether this needs you.'
                )}
              </p>
            ) : null}
            {decision.state === 'settled' && decision.settlement ? (
              isWithdrawnDecision(decision) ? (
                <WithdrawnSection settlement={decision.settlement} />
              ) : (
                <>
                  <SettlementSection
                    workstream={workstream}
                    decision={decision}
                    settlement={decision.settlement}
                  />
                  <ReopenSection workstreamId={workstream.id} decision={decision} />
                </>
              )
            ) : null}
            <ThreadSection decision={decision} />
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
