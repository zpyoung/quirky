import { useState } from 'react'
import { Check, ChevronDown, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { AgentJournalBrainstormStepItem } from '../../../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import type { BrainstormStep } from '../../../../../shared/agent-session-brainstorm/brainstorm-steps'
import { answeredQuestionLines, summarizeStepAnswer } from './brainstorm-answer-summary'
import { BrainstormMarkdown } from './BrainstormMarkdown'

function Detail({ item, step }: { item: AgentJournalBrainstormStepItem; step: BrainstormStep }) {
  const { answer } = item
  return (
    <div className="flex flex-col gap-2 border-t border-border px-3 py-2 text-xs text-muted-foreground">
      {step.intro_md ? <BrainstormMarkdown text={step.intro_md} /> : null}
      {step.kind === 'questions' && answer?.kind === 'questions' ? (
        <dl className="flex flex-col gap-1">
          {answeredQuestionLines(step, answer).map((line) => (
            <div key={line.prompt}>
              <dt className="text-foreground">{line.prompt}</dt>
              <dd>{line.value ?? translate('components.chat.brainstorm.skipped', 'Skipped')}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p>{summarizeStepAnswer(step, answer)}</p>
      )}
      {answer && 'comment' in answer && answer.comment ? (
        <p className="[overflow-wrap:anywhere]">{answer.comment}</p>
      ) : null}
    </div>
  )
}

/** An answered or replaced step as one line, with the answer a click away. */
export function BrainstormCollapsedStep({
  item,
  step
}: {
  item: AgentJournalBrainstormStepItem
  step: BrainstormStep
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const superseded = item.state === 'superseded'
  const summary = superseded
    ? translate('components.chat.brainstorm.superseded', 'Replaced')
    : summarizeStepAnswer(step, item.answer)
  return (
    <div
      data-brainstorm-step={item.stepId}
      data-brainstorm-state={item.state}
      className="rounded-lg border border-border bg-card text-card-foreground"
    >
      <div className="flex min-w-0 items-center gap-2 px-3 py-1.5 text-xs text-muted-foreground">
        <Check aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">
          <span className="text-foreground">{step.title}</span>
          {summary === '' ? null : ` · ${summary}`}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
          {expanded
            ? translate('components.chat.brainstorm.collapse', 'Collapse')
            : translate('components.chat.brainstorm.expand', 'Expand')}
        </Button>
      </div>
      {expanded ? <Detail item={item} step={step} /> : null}
    </div>
  )
}
