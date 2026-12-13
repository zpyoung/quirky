import React, { useState } from 'react'
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent
} from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy
} from '@dnd-kit/sortable'
import { ChevronRight, Plus } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { translate } from '@/i18n/i18n'
import {
  issueWorkflowsArchive,
  issueWorkflowsReorder,
  issueWorkflowsRestore,
  issueWorkflowsSetEnabled
} from '@/runtime/runtime-issue-workflows-client'
import { useAppStore } from '@/store'
import type { WorkflowSummary } from '../../../../../shared/issues/workflows/workflow-run-types'
import type { WorkflowStarter } from '../../../../../shared/issues/workflows/workflow-starters'
import { useWorkflowEditorTarget } from './workflow-editor-target'
import { workflowActionErrorText } from './workflow-run-actions'
import { WorkflowArchiveDialog } from './WorkflowArchiveDialog'
import { WorkflowRow } from './WorkflowRow'
import { WorkflowStarterCards } from './WorkflowStarterCards'

type AutomationWorkflowsPaneProps = {
  targetKey: string
  workflows: readonly WorkflowSummary[]
  archived: readonly WorkflowSummary[]
  onOpenEditor: (workflow: string | null, initialYaml?: string) => void
  onOpenArchived: (workflow: string) => void
  onOpenReview: (workflow: string) => void
}

function ArchivedWorkflows({
  archived,
  disabled,
  onRestore,
  onOpen
}: {
  archived: readonly WorkflowSummary[]
  disabled: boolean
  onRestore: (slug: string) => void
  onOpen: (slug: string) => void
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  if (archived.length === 0) {
    return null
  }
  return (
    <div data-slot="workflow-archived" className="px-3">
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger variant="row" className="px-1">
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <ChevronRight className={open ? 'size-3.5 rotate-90' : 'size-3.5'} />
            {translate('issues.workflows.automation.archived', 'Archived')}
            <Badge variant="secondary">{archived.length}</Badge>
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul className="flex flex-col">
            {archived.map((workflow) => (
              <li
                key={workflow.uid}
                data-slot="workflow-archived-row"
                className="flex items-center gap-2 border-b border-border px-1 py-2 text-[13px]"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-muted-foreground">{workflow.name}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {workflow.triggerSummary}
                  </div>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => onOpen(workflow.slug)}
                >
                  {translate('issues.workflows.automation.runsAndRevisions', 'Runs and revisions')}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => onRestore(workflow.slug)}
                >
                  {translate('issues.workflows.automation.restore', 'Restore')}
                </Button>
              </li>
            ))}
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}

/** The Workflows tab: ordered list with drag and keyboard reorder, starters when empty, and Archived. */
export function AutomationWorkflowsPane({
  targetKey,
  workflows,
  archived,
  onOpenEditor,
  onOpenArchived,
  onOpenReview
}: AutomationWorkflowsPaneProps): React.JSX.Element {
  const host = useWorkflowEditorTarget(targetKey)
  const refresh = useAppStore((state) => state.refreshIssueWorkflowsTarget)
  const [order, setOrder] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [archiving, setArchiving] = useState<WorkflowSummary | null>(null)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  const shown = order
    ? order.flatMap((slug) => workflows.filter((workflow) => workflow.slug === slug))
    : workflows

  const run = async (work: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true)
    setError(null)
    try {
      await work()
      await refresh(targetKey)
      return true
    } catch (failure) {
      setError(workflowActionErrorText(failure))
      return false
    } finally {
      setBusy(false)
    }
  }

  const handleDragEnd = (event: DragEndEvent): void => {
    const { active, over } = event
    if (!host || !over || active.id === over.id) {
      return
    }
    const slugs = shown.map((workflow) => workflow.slug)
    const from = slugs.indexOf(String(active.id))
    const to = slugs.indexOf(String(over.id))
    if (from === -1 || to === -1) {
      return
    }
    const next = arrayMove(slugs, from, to)
    setOrder(next)
    void run(() =>
      issueWorkflowsReorder(host.client, { target: host.target, workflows: next })
    ).then(() => setOrder(null))
  }

  const handleStarter = (starter: WorkflowStarter | null): void =>
    starter ? onOpenEditor(null, starter.yaml) : onOpenEditor(null)

  const confirmArchive = (): void => {
    if (!host || !archiving) {
      return
    }
    void run(() =>
      issueWorkflowsArchive(host.client, { target: host.target, workflow: archiving.slug })
    ).then((ok) => {
      if (ok) {
        setArchiving(null)
      }
    })
  }

  return (
    <div data-slot="automation-workflows" className="flex flex-col">
      <div className="flex items-center gap-3 px-3 py-2">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">
          {translate(
            'issues.workflows.automation.orderHint',
            'Workflows run top to bottom. The first matching workflow claims the issue; ones marked "Also runs" run alongside.'
          )}
        </p>
        <Button type="button" size="sm" onClick={() => onOpenEditor(null)}>
          <Plus />
          {translate('issues.workflows.automation.newWorkflow', 'New workflow')}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="px-3 pb-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {workflows.length === 0 && archived.length === 0 ? (
        <WorkflowStarterCards onPick={handleStarter} />
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext
            items={shown.map((workflow) => workflow.slug)}
            strategy={verticalListSortingStrategy}
          >
            <ul className="flex flex-col border-t border-border">
              {shown.map((workflow) => (
                <WorkflowRow
                  key={workflow.uid}
                  workflow={workflow}
                  disabled={busy}
                  onOpen={(slug) => onOpenEditor(slug)}
                  onOpenReview={onOpenReview}
                  onToggle={(slug, enabled) =>
                    host
                      ? void run(() =>
                          issueWorkflowsSetEnabled(host.client, {
                            target: host.target,
                            workflow: slug,
                            enabled
                          })
                        )
                      : undefined
                  }
                  onArchive={setArchiving}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      )}
      <ArchivedWorkflows
        archived={archived}
        disabled={busy}
        onOpen={onOpenArchived}
        onRestore={(slug) =>
          host
            ? void run(() =>
                issueWorkflowsRestore(host.client, { target: host.target, workflow: slug })
              )
            : undefined
        }
      />
      <WorkflowArchiveDialog
        workflowName={archiving?.name ?? null}
        busy={busy}
        error={archiving ? error : null}
        onConfirm={confirmArchive}
        onCancel={() => setArchiving(null)}
      />
    </div>
  )
}
