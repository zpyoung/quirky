import { ChevronDown } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  DECISION_STATUSES,
  type DecisionRecord,
  type DecisionStatus
} from '../../../../shared/issues/issue-types'
import { decisionStatusBadgeVariant, decisionStatusLabel } from './decision-display'
import { IssueEditableText, type TextSaveOutcome } from './IssueEditableText'

export type DecisionPatch = Partial<
  Pick<
    DecisionRecord,
    'title' | 'status' | 'supersededBy' | 'context' | 'decision' | 'consequences'
  >
>

type DecisionDetailProps = {
  decision: DecisionRecord
  others: readonly DecisionRecord[]
  readOnly: boolean
  notice: string | null
  onSave: (patch: DecisionPatch, baseRevision: number) => Promise<TextSaveOutcome>
  onSelectDecision: (id: string) => void
  onOpenIssue: (issueId: string) => void
}

function Section({
  label,
  children
}: {
  label: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
        {label}
      </h3>
      {children}
    </section>
  )
}

/** One decision: context, decision and consequences edited in place, with status and links. */
export function DecisionDetail({
  decision,
  others,
  readOnly,
  notice,
  onSave,
  onSelectDecision,
  onOpenIssue
}: DecisionDetailProps): React.JSX.Element {
  const supersedes = others.filter((other) => other.supersededBy === decision.id)
  const text = (
    field: 'context' | 'decision' | 'consequences',
    label: string,
    placeholder: string
  ) => (
    <Section label={label}>
      <IssueEditableText
        key={`${decision.uid}:${field}`}
        value={decision[field]}
        baseRevision={decision.revision}
        multiline
        disabled={readOnly}
        ariaLabel={label}
        placeholder={placeholder}
        onCommit={(value, base) => onSave({ [field]: value }, base)}
      />
    </Section>
  )

  return (
    <section
      aria-label={translate('issues.decisions.detail', 'Decision details')}
      className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-6 scrollbar-sleek"
    >
      <div className="flex items-center gap-2">
        <span className="font-mono text-xs text-muted-foreground">{decision.id}</span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="xs" disabled={readOnly}>
              <Badge variant={decisionStatusBadgeVariant(decision.status)}>
                {decisionStatusLabel(decision.status)}
              </Badge>
              <ChevronDown className="text-muted-foreground" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {DECISION_STATUSES.filter(
              (status): status is Exclude<DecisionStatus, 'superseded'> => status !== 'superseded'
            ).map((status) => (
              <DropdownMenuItem
                key={status}
                onSelect={() => void onSave({ status, supersededBy: null }, decision.revision)}
              >
                {decisionStatusLabel(status)}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger disabled={others.length === 0}>
                {translate('issues.decisions.supersededBy', 'Superseded by…')}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {others.map((other) => (
                  <DropdownMenuItem
                    key={other.uid}
                    onSelect={() =>
                      void onSave(
                        { status: 'superseded', supersededBy: other.id },
                        decision.revision
                      )
                    }
                  >
                    <span className="font-mono text-xs text-muted-foreground">{other.id}</span>
                    <span className="truncate">{other.title}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {notice ? <p className="text-xs text-muted-foreground">{notice}</p> : null}
      <IssueEditableText
        key={`${decision.uid}:title`}
        value={decision.title}
        baseRevision={decision.revision}
        multiline={false}
        disabled={readOnly}
        ariaLabel={translate('issues.decisions.title', 'Decision title')}
        onCommit={(title, base) => onSave({ title }, base)}
      />
      {text(
        'context',
        translate('issues.decisions.context', 'Context'),
        translate('issues.decisions.contextPlaceholder', 'What led to this decision?')
      )}
      {text(
        'decision',
        translate('issues.decisions.decision', 'Decision'),
        translate('issues.decisions.decisionPlaceholder', 'What was decided?')
      )}
      {text(
        'consequences',
        translate('issues.decisions.consequences', 'Consequences'),
        translate('issues.decisions.consequencesPlaceholder', 'What follows from it?')
      )}
      {decision.supersededBy || supersedes.length > 0 || decision.relatedIssueIds.length > 0 ? (
        <div className="flex flex-col gap-1 text-[13px]">
          {decision.supersededBy ? (
            <p>
              <span className="text-muted-foreground">
                {translate('issues.decisions.supersededByLabel', 'Superseded by')}{' '}
              </span>
              <button
                type="button"
                onClick={() => onSelectDecision(decision.supersededBy ?? '')}
                className="font-mono text-xs text-primary hover:underline"
              >
                {decision.supersededBy}
              </button>
            </p>
          ) : null}
          {supersedes.length > 0 ? (
            <p>
              <span className="text-muted-foreground">
                {translate('issues.decisions.supersedes', 'Supersedes')}{' '}
              </span>
              {supersedes.map((other) => (
                <button
                  key={other.uid}
                  type="button"
                  onClick={() => onSelectDecision(other.id)}
                  className="mr-2 font-mono text-xs text-primary hover:underline"
                >
                  {other.id}
                </button>
              ))}
            </p>
          ) : null}
          {decision.relatedIssueIds.length > 0 ? (
            <p>
              <span className="text-muted-foreground">
                {translate('issues.decisions.relatedIssues', 'From')}{' '}
              </span>
              {decision.relatedIssueIds.map((issueId) => (
                <button
                  key={issueId}
                  type="button"
                  onClick={() => onOpenIssue(issueId)}
                  className="mr-2 font-mono text-xs text-primary hover:underline"
                >
                  {issueId}
                </button>
              ))}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
