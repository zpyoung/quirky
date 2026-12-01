import { LayoutList, Columns3, Plus } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useShortcutKeyComboDetails } from '@/hooks/useShortcutLabel'
import { ShortcutKeyCombo } from '@/components/ShortcutKeyCombo'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  ISSUE_KINDS,
  ISSUE_PRIORITIES,
  type IssueKind,
  type IssueLabel,
  type IssuePriority,
  type IssueSavedViewFilter
} from '../../../../shared/issues/issue-types'
import type { IssuesViewMode } from '@/store/slices/issues'
import { issueKindLabel, issuePriorityLabel } from './issue-display'
import { IssuesFilterChip } from './IssuesFilterChip'

type FiledBy = 'human' | 'agent'

type IssuesToolbarProps = {
  title: string
  filters: IssueSavedViewFilter
  labels: readonly IssueLabel[]
  worktreeOptions: readonly { id: string; name: string }[]
  viewMode: IssuesViewMode
  showViewControls: boolean
  readOnly: boolean
  onFiltersChange: (filters: IssueSavedViewFilter) => void
  onViewModeChange: (mode: IssuesViewMode) => void
  onNewIssue: () => void
}

export function IssuesToolbar({
  title,
  filters,
  labels,
  worktreeOptions,
  viewMode,
  showViewControls,
  readOnly,
  onFiltersChange,
  onViewModeChange,
  onNewIssue
}: IssuesToolbarProps): React.JSX.Element {
  const newIssueCombo = useShortcutKeyComboDetails('issues.create').at(0)
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
      <h1 className="mr-2 text-sm font-semibold">{title}</h1>
      {showViewControls ? (
        <>
          <IssuesFilterChip<IssueKind>
            label={translate('issues.filters.kind', 'Kind')}
            options={ISSUE_KINDS.map((kind) => ({ value: kind, label: issueKindLabel(kind) }))}
            selected={filters.kind ?? []}
            onChange={(kind) => onFiltersChange({ ...filters, kind })}
          />
          <IssuesFilterChip<IssuePriority>
            label={translate('issues.filters.priority', 'Priority')}
            options={ISSUE_PRIORITIES.map((priority) => ({
              value: priority,
              label: issuePriorityLabel(priority)
            }))}
            selected={filters.priority ?? []}
            onChange={(priority) => onFiltersChange({ ...filters, priority })}
          />
          <IssuesFilterChip<string>
            label={translate('issues.filters.label', 'Label')}
            options={labels.map((label) => ({ value: label.name, label: label.name }))}
            selected={filters.label ?? []}
            onChange={(label) => onFiltersChange({ ...filters, label })}
          />
          <IssuesFilterChip<FiledBy>
            label={translate('issues.filters.filedBy', 'Filed by')}
            options={[
              { value: 'human', label: translate('issues.filters.filedByYou', 'You') },
              { value: 'agent', label: translate('issues.filters.filedByAgents', 'Agents') }
            ]}
            selected={filters.filedBy ?? []}
            onChange={(filedBy) => onFiltersChange({ ...filters, filedBy })}
          />
          <IssuesFilterChip<string>
            label={translate('issues.filters.worktree', 'Worktree')}
            options={worktreeOptions.map((worktree) => ({
              value: worktree.id,
              label: worktree.name
            }))}
            selected={filters.worktreeId ? [filters.worktreeId] : []}
            onChange={(selected) => onFiltersChange({ ...filters, worktreeId: selected.at(-1) })}
          />
        </>
      ) : null}
      <div className="ml-auto flex items-center gap-2">
        {showViewControls ? (
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={viewMode}
            aria-label={translate('issues.toolbar.viewMode', 'Layout')}
            onValueChange={(value) => {
              if (value === 'list' || value === 'board') {
                onViewModeChange(value)
              }
            }}
          >
            <ToggleGroupItem value="list">
              <LayoutList />
              {translate('issues.toolbar.list', 'List')}
            </ToggleGroupItem>
            <ToggleGroupItem value="board">
              <Columns3 />
              {translate('issues.toolbar.board', 'Board')}
            </ToggleGroupItem>
          </ToggleGroup>
        ) : null}
        <Button size="sm" disabled={readOnly} onClick={onNewIssue}>
          <Plus />
          {translate('issues.toolbar.newIssue', 'New issue')}
          {newIssueCombo ? (
            <ShortcutKeyCombo
              keys={newIssueCombo.keys}
              keyCapClassName="min-w-4 border-primary-foreground/30 bg-primary-foreground/15 px-1 py-px text-2xs text-primary-foreground"
              separatorClassName="text-2xs text-primary-foreground"
            />
          ) : null}
        </Button>
      </div>
    </div>
  )
}
