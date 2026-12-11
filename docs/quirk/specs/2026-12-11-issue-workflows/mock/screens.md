# Screens (mock v4)

## Automation view (`automation`)

See every rule and every match (pending, held, queued, active, recent), approve or dismiss, and pause all issue automation.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | empty |  |
| state | paused |  |
| skipped state | loading | served from the local issue store like the other Issues views, which show no loading state |
| element | Automation entry in the Issues sidebar (`sidebar-entry`) | IssuesViewsSidebar ViewRow |
| element | Pause issue automation (`global-pause`) | Switch |
| element | Global max active runs (`global-max`) | Input |
| element | Rules / Pending / Held / Queued / Active / Recent tabs (`tabs`) | Tabs |
| element | Rule row (order, toggle, summary, approval, cap) (`rule-row`) | gap |
| element | Drag handle to reorder rules (`rule-order`) | gap |
| element | New rule (`new-rule`) | Button |
| element | Pending approval row with Approve / Dismiss (`pending-row`) | IssueRow |
| element | Held match row (waiting on branch / paused) (`held-row`) | IssueRow |
| element | Recent outcome row (done, failed, dropped) with reason (`recent-row`) | IssueRow |
| element | Starter templates in empty state (`starter-templates`) | gap |

## Workflow editor (`rule-editor`)

Build a workflow as a canvas of trigger, condition, action, wait, issue-action and notify nodes, or edit the same file as YAML.

| Kind | Name | Notes |
|---|---|---|
| state | visual | default |
| state | action-selected |  |
| state | test |  |
| state | yaml |  |
| state | invalid |  |
| state | also-runs-blocked |  |
| element | Workflow name (`rule-name`) | Input |
| element | Visual / YAML tabs (`editor-tabs`) | Tabs |
| element | Also runs (doesn't claim the issue) (`also-runs`) | Switch |
| element | Workflow canvas (`canvas`) | PipelineCanvas |
| element | Trigger node (`trigger-node`) | PipelineCanvasStageNode |
| element | Condition node (`condition-node`) | PipelineCanvasStageNode |
| element | Start-work action node (`action-node`) | PipelineCanvasStageNode |
| element | Wait node with timeout (`wait-node`) | PipelineCanvasStageNode |
| element | Issue action node (`issue-op-node`) | PipelineCanvasStageNode |
| element | Notify node (`notify-node`) | PipelineCanvasStageNode |
| element | On-failure path (`failure-path`) | gap |
| element | Add-node palette (`node-palette`) | gap |
| element | Node inspector (`node-popover`) | StageEditorPopover |
| element | Trigger criteria chips (`criteria`) | IssuesFilterChip |
| element | Location glob (`location-glob`) | Input |
| element | Add criterion (`add-criterion`) | DropdownMenu |
| element | Accept issues filed by automation (`accept-automation`) | Switch |
| element | Matches today + Run on these (`match-preview`) | gap |
| element | Action type (`action-picker`) | ToggleGroup |
| element | Pipeline (`pipeline`) | Select |
| element | Repo and base (`repo-base`) | Select |
| element | Orchestrator (`orchestrator`) | Select |
| element | Ask first / Start automatically (`approval`) | ToggleGroup |
| element | Max active (`cap`) | Input |
| element | YAML editor (`yaml-editor`) | PipelineYamlEditor |
| element | Invalid file notice with last-valid fallback (`file-invalid`) | gap |
| element | Save (`save`) | Button |
| element | Test workflow (dry run) (`test-workflow`) | Button |
| element | Zoom and Fit (`canvas-controls`) | PipelineCanvas controls |
| element | Built-in unmerged-branch guard on the trigger (`branch-guard`) | gap |
| element | Labeled condition output (`out-yes`) | gap |
| element | Failed output (`out-failed`) | gap |
| element | Timed out output (`out-timeout`) | gap |
| element | + insert node on an edge (`insert-node`) | gap |
| element | Per-action approval override (`approval-override`) | Select |
| element | Dry-run explanation panel (`test-panel`) | gap |
| element | Issue to test against (`test-issue`) | Select |
| element | Also-runs workflows can't start work (`also-runs-error`) | gap |

## Run on existing matches (`run-on-these`)

Explicit backfill: choose which of today's matching issues to start, seeing how many start now versus queue.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| skipped state | empty | the action is disabled when nothing matches |
| element | Matching issues with checkboxes (`issue-checklist`) | Checkbox |
| element | Now vs queued summary (`cap-summary`) | gap |
| element | Start runs (`confirm`) | Button |
| element | Exactly what is approved (`approval-scope`) | gap |

## Workflow run (`run-detail`)

Follow one workflow run for one issue step by step: what happened, what it waits on, and how to retry or cancel.

| Kind | Name | Notes |
|---|---|---|
| state | waiting | default |
| state | timeline |  |
| state | failed |  |
| element | Step timeline (`run-timeline`) | gap |
| element | Current wait with timeout and Skip wait (`wait-step`) | gap |
| element | Retry from this step (`retry-step`) | Button |
| element | Cancel run (`cancel-run`) | Button |
| element | Canvas / Timeline (`run-view-tabs`) | Tabs |
| element | Run on its pinned canvas (`run-canvas`) | PipelineCanvas |
| element | Node inputs, outputs, attempts (`run-node-detail`) | gap |
| element | Continue without waiting (manual override) (`skip-wait`) | Button |

## Issue automation banner (`issue-banner`)

On the issue itself, show what a rule is doing with it and offer the one action that fits.

| Kind | Name | Notes |
|---|---|---|
| state | pending | default |
| state | held-branch |  |
| state | abandoned |  |
| state | queued |  |
| state | active |  |
| state | failed |  |
| state | dropped |  |
| element | Automation banner in the issue side pane (`banner`) | gap |
| element | Approve (`approve`) | Button |
| element | Dismiss (`dismiss`) | Button |
| element | Release now (`release`) | Button |
| element | Retry (`retry`) | Button |
| element | Open run / workstream / bot item (`run-link`) | Button |
| element | Activity entry naming the rule (`activity`) | IssueActivityFeed |
| element | Collapsible list of also-runs runs (`also-running`) | Collapsible |

## Mobile: Needs you (`mobile-approvals`)

Approve or dismiss pending rule matches from the paired phone.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | empty |  |
| element | Pending approval card (`approval-card`) | gap |
| element | Approve (`m-approve`) | gap |
| element | Dismiss (`m-dismiss`) | ConfirmModal |

## Gaps

- Automation view / Rule row (order, toggle, summary, approval, cap) (`rule-row`)
- Automation view / Drag handle to reorder rules (`rule-order`)
- Automation view / Starter templates in empty state (`starter-templates`)
- Workflow editor / On-failure path (`failure-path`)
- Workflow editor / Add-node palette (`node-palette`)
- Workflow editor / Matches today + Run on these (`match-preview`)
- Workflow editor / Invalid file notice with last-valid fallback (`file-invalid`)
- Workflow editor / Built-in unmerged-branch guard on the trigger (`branch-guard`)
- Workflow editor / Labeled condition output (`out-yes`)
- Workflow editor / Failed output (`out-failed`)
- Workflow editor / Timed out output (`out-timeout`)
- Workflow editor / + insert node on an edge (`insert-node`)
- Workflow editor / Dry-run explanation panel (`test-panel`)
- Workflow editor / Also-runs workflows can't start work (`also-runs-error`)
- Run on existing matches / Now vs queued summary (`cap-summary`)
- Run on existing matches / Exactly what is approved (`approval-scope`)
- Workflow run / Step timeline (`run-timeline`)
- Workflow run / Current wait with timeout and Skip wait (`wait-step`)
- Workflow run / Node inputs, outputs, attempts (`run-node-detail`)
- Issue automation banner / Automation banner in the issue side pane (`banner`)
- Mobile: Needs you / Pending approval card (`approval-card`)
- Mobile: Needs you / Approve (`m-approve`)
