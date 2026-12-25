import { Badge } from '@/components/ui/badge'
import { translate } from '@/i18n/i18n'
import type {
  ObjectiveDetailRequirements,
  RequirementCoverageState
} from '../../../shared/fork-heimdall-objective/requirement-contract'

function coverageLabel(coverage: RequirementCoverageState): string {
  switch (coverage) {
    case 'planned':
      return translate('fork.heimdallObjective.requirements.planned', 'Planned')
    case 'outdated':
      return translate('fork.heimdallObjective.requirements.outdated', 'Needs remapping')
    case 'uncovered':
      return translate('fork.heimdallObjective.requirements.uncovered', 'No task')
  }
}

function requirementNotices(requirements: ObjectiveDetailRequirements): string[] {
  if (requirements.status === 'unsupported') {
    return [
      translate(
        'fork.heimdallObjective.requirements.unsupported',
        'This host can’t track requirements for this objective, so coverage isn’t checked.'
      )
    ]
  }
  const uncovered = [...requirements.uncoveredIds, ...requirements.outdatedIds]
  return [
    ...(requirements.pending
      ? [
          requirements.status === 'approved'
            ? translate(
                'fork.heimdallObjective.requirements.pendingChange',
                'A proposed change is waiting for approval.'
              )
            : translate(
                'fork.heimdallObjective.requirements.awaitingApproval',
                'Waiting for approval of the first requirements.'
              )
        ]
      : []),
    ...(requirements.sourceChanged
      ? [
          translate(
            'fork.heimdallObjective.requirements.sourceChanged',
            'The brief or plan changed after approval. The approved requirements still apply.'
          )
        ]
      : []),
    ...(requirements.planRevision !== null && uncovered.length > 0
      ? [
          translate(
            'fork.heimdallObjective.requirements.incomplete',
            'No current task is planned for {{ids}}.',
            { ids: uncovered.join(', ') }
          )
        ]
      : [])
  ]
}

function requirementRevisions({
  approvedRevision,
  planRevision
}: ObjectiveDetailRequirements): string | null {
  if (approvedRevision === null) {
    return null
  }
  return planRevision === null
    ? translate(
        'fork.heimdallObjective.requirements.approvedOnly',
        'Approved revision {{approved}} · no plan yet',
        { approved: approvedRevision }
      )
    : translate(
        'fork.heimdallObjective.requirements.approvedAgainstPlan',
        'Approved revision {{approved}} · plan revision {{plan}}',
        { approved: approvedRevision, plan: planRevision }
      )
}

export function ObjectiveRequirements({
  requirements
}: {
  requirements: ObjectiveDetailRequirements
}): React.JSX.Element {
  return (
    <section aria-labelledby="objective-requirements-title">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3
          id="objective-requirements-title"
          className="text-xs font-semibold uppercase tracking-[0.05em] text-muted-foreground"
        >
          {translate('fork.heimdallObjective.requirements.title', 'Requirements')}
        </h3>
        <span className="text-xs tabular-nums text-muted-foreground">
          {requirementRevisions(requirements)}
        </span>
      </div>
      {requirementNotices(requirements).map((notice) => (
        <p
          key={notice}
          className="mb-2 rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2 text-xs text-status-warning-foreground"
          role="status"
        >
          {notice}
        </p>
      ))}
      {requirements.requirements.length > 0 ? (
        <ol className="divide-y divide-border rounded-md border border-border bg-muted/10">
          {requirements.requirements.map((requirement) => (
            <li key={requirement.id} className="flex items-start gap-2 px-3 py-2 text-xs">
              <span className="font-mono text-[11px] text-muted-foreground">{requirement.id}</span>
              <div className="min-w-0 flex-1">
                <p className="break-words text-foreground">{requirement.excerpt}</p>
                {requirement.taskKeys.length > 0 ? (
                  <p className="mt-0.5 break-words font-mono text-[11px] text-muted-foreground">
                    {requirement.taskKeys.join(', ')}
                  </p>
                ) : null}
              </div>
              {requirement.required ? null : (
                <Badge variant="outline">
                  {translate('fork.heimdallObjective.requirements.optional', 'Optional')}
                </Badge>
              )}
              <Badge variant={requirement.coverage === 'planned' ? 'secondary' : 'outline'}>
                {coverageLabel(requirement.coverage)}
              </Badge>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  )
}
