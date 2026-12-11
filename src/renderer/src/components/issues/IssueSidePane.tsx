import { useState } from 'react'
import { Maximize2, Minimize2, X } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { Button } from '@/components/ui/button'
import type { IssueDetail, IssueLabel, IssueRecord } from '../../../../shared/issues/issue-types'
import type { IssueFieldPatch, IssueUpdateOutcome, IssuesConflict } from '@/store/slices/issues'
import { issueActorLabel } from './issue-display'
import { IssueActivityFeed } from './IssueActivityFeed'
import { IssueAttachments } from './IssueAttachments'
import { IssueConflictPicker } from './IssueConflictPicker'
import { IssueEditableText } from './IssueEditableText'
import { IssuePropertiesRail } from './IssuePropertiesRail'

type IssueSidePaneProps = {
  targetKey: string
  issue: IssueRecord
  detail: IssueDetail | null
  conflict: IssuesConflict | null
  labelCatalog: readonly IssueLabel[]
  readOnly: boolean
  expanded: boolean
  onToggleExpanded: () => void
  onClose: () => void
  onSelectIssueId: (id: string) => void
}

/** One issue open beside the list: editable text, activity, and the properties rail. */
export function IssueSidePane({
  targetKey,
  issue,
  detail,
  conflict,
  labelCatalog,
  readOnly,
  expanded,
  onToggleExpanded,
  onClose,
  onSelectIssueId
}: IssueSidePaneProps): React.JSX.Element {
  const updateIssueFields = useAppStore((state) => state.updateIssueFields)
  const keepYourIssueEdit = useAppStore((state) => state.keepYourIssueEdit)
  const takeTheirIssueEdit = useAppStore((state) => state.takeTheirIssueEdit)
  const commentOnIssue = useAppStore((state) => state.commentOnIssue)
  const requestIssueStartWork = useAppStore((state) => state.requestIssueStartWork)
  const environmentId = useAppStore((state) => state.issuesTargets[targetKey]?.environmentId)
  const [error, setError] = useState<string | null>(null)
  const [resolving, setResolving] = useState(false)
  const activity = detail?.issue.id === issue.id ? detail.activity : []
  const lastEditor = activity.toReversed().find((entry) => entry.type === 'edit')

  const save = async (patch: IssueFieldPatch, ifRevision?: number): Promise<void> => {
    const outcome = await updateIssueFields(targetKey, issue, patch, { ifRevision })
    setError(outcome.kind === 'error' ? outcome.message : null)
  }

  const saveText = (patch: IssueFieldPatch, ifRevision: number): Promise<IssueUpdateOutcome> =>
    updateIssueFields(targetKey, issue, patch, { ifRevision })

  const resolveKeepYours = async (): Promise<void> => {
    setResolving(true)
    const outcome = await keepYourIssueEdit(targetKey)
    setError(outcome.kind === 'error' ? outcome.message : null)
    setResolving(false)
  }

  return (
    <section
      aria-label={translate('issues.pane.label', 'Issue details')}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <header className="flex items-center gap-1 border-b border-border px-3 py-1.5">
        <span className="font-mono text-xs text-muted-foreground">{issue.id}</span>
        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={
              expanded
                ? translate('issues.pane.collapse', 'Back to side pane')
                : translate('issues.pane.expand', 'Expand to full page')
            }
            onClick={onToggleExpanded}
          >
            {expanded ? <Minimize2 /> : <Maximize2 />}
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={translate('issues.pane.close', 'Close')}
            onClick={onClose}
          >
            <X />
          </Button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4 scrollbar-sleek">
          <IssueEditableText
            key={`${issue.uid}:title`}
            value={issue.title}
            baseRevision={issue.revision}
            multiline={false}
            disabled={readOnly}
            ariaLabel={translate('issues.pane.title', 'Title')}
            onCommit={(title, base) => saveText({ title }, base)}
          />
          {conflict && conflict.issueId === issue.id ? (
            <IssueConflictPicker
              conflict={conflict}
              theirName={
                lastEditor
                  ? issueActorLabel(lastEditor.actor)
                  : translate('issues.conflict.someone', 'Someone')
              }
              busy={resolving}
              onKeepYours={() => void resolveKeepYours()}
              onTakeTheirs={() => takeTheirIssueEdit(targetKey)}
            />
          ) : null}
          <IssueEditableText
            key={`${issue.uid}:description`}
            value={issue.description}
            baseRevision={issue.revision}
            multiline
            disabled={readOnly}
            ariaLabel={translate('issues.pane.description', 'Description')}
            placeholder={translate('issues.pane.descriptionPlaceholder', 'Add a description…')}
            onCommit={(description, base) => saveText({ description }, base)}
          />
          <IssueAttachments
            key={issue.uid}
            issue={issue}
            attachments={detail?.issue.uid === issue.uid ? detail.attachments : undefined}
            environmentId={environmentId}
            readOnly={readOnly}
          />
          {error ? <p className="text-xs text-destructive">{error}</p> : null}
          <IssueActivityFeed
            activity={activity}
            disabled={readOnly}
            onComment={(body) => commentOnIssue(targetKey, issue.id, body)}
          />
        </div>
        <IssuePropertiesRail
          issue={issue}
          labelCatalog={labelCatalog}
          readOnly={readOnly}
          onPatch={(patch) => void save(patch)}
          onSelectIssueId={onSelectIssueId}
          onStartWork={() => requestIssueStartWork(issue.id, targetKey)}
        />
      </div>
    </section>
  )
}
