import { translate } from '@/i18n/i18n'
import { Button } from '@/components/ui/button'
import type { IssueRecord } from '../../../../shared/issues/issue-types'
import type { IssueFieldPatch, IssuesConflict } from '@/store/slices/issues'

type ConflictField = keyof IssueFieldPatch

function conflictField(patch: IssueFieldPatch): ConflictField {
  if (patch.description !== undefined) {
    return 'description'
  }
  if (patch.title !== undefined) {
    return 'title'
  }
  return 'description'
}

function fieldLabel(field: ConflictField): string {
  return field === 'title'
    ? translate('issues.conflict.fieldTitle', 'title')
    : translate('issues.conflict.fieldDescription', 'description')
}

function theirValue(issue: IssueRecord, field: ConflictField): string {
  return field === 'title' ? issue.title : issue.description
}

type IssueConflictPickerProps = {
  conflict: IssuesConflict
  /** Who saved the other version, when the activity names them. */
  theirName: string
  busy: boolean
  onKeepYours: () => void
  onTakeTheirs: () => void
}

/** SC-11: both versions of a field edited at once, so nothing is lost silently. */
export function IssueConflictPicker({
  conflict,
  theirName,
  busy,
  onKeepYours,
  onTakeTheirs
}: IssueConflictPickerProps): React.JSX.Element {
  const field = conflictField(conflict.patch)
  const yours = conflict.patch[field]
  return (
    <div
      role="alert"
      className="flex flex-col gap-2 rounded-md border border-status-warning-border bg-status-warning-background p-3 text-status-warning-foreground"
    >
      <p className="text-sm font-medium">
        {translate(
          'issues.conflict.heading',
          '{{who}} changed the {{field}} while you were editing.',
          { who: theirName, field: fieldLabel(field) }
        )}
      </p>
      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1.5">
          <span className="text-2xs uppercase tracking-wider">
            {translate('issues.conflict.yours', 'Yours')}
          </span>
          <p className="whitespace-pre-wrap text-sm">{typeof yours === 'string' ? yours : ''}</p>
          <Button size="xs" variant="outline" disabled={busy} onClick={onKeepYours}>
            {translate('issues.conflict.keepYours', 'Keep yours')}
          </Button>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-2xs uppercase tracking-wider">{theirName}</span>
          <p className="whitespace-pre-wrap text-sm">{theirValue(conflict.theirs, field)}</p>
          <Button size="xs" variant="outline" disabled={busy} onClick={onTakeTheirs}>
            {translate('issues.conflict.takeTheirs', 'Take theirs')}
          </Button>
        </div>
      </div>
    </div>
  )
}
