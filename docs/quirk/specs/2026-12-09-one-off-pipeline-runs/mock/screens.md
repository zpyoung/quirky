# Screens (mock v1)

## Worktree right-click menu (`worktree-menu`)

Start a one-off run on this worktree, or open its past runs.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | run-active |  |
| state | remote-too-old |  |
| element | Run pipeline… (`run-pipeline-item`) | ContextMenuItem |
| element | Pipeline runs… (`pipeline-runs-item`) | ContextMenuItem |
| element | Disabled reason (`disabled-reason`) | Tooltip |

## Run pipeline dialog (`launch-form`)

Pick a pipeline and a goal, see what the run will touch, and start it.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | dirty-and-busy |  |
| state | folder |  |
| state | error |  |
| skipped state | empty | Feature and Bug starters are always seeded, so the pipeline list is never empty |
| element | Pipeline picker (`pipeline-select`) | Select |
| element | Goal or issue link (`goal-field`) | Textarea |
| element | Options (start stage, orchestrator) (`options-disclosure`) | Collapsible |
| element | Uncommitted files note (`dirty-note`) | gap |
| element | Live agent / workstream warning (`busy-warning`) | gap |
| element | Run (`run-btn`) | Button |

## Worktree row with stage chip (`worktree-row`)

Show at a glance that a run is going on this worktree, and where it is.

| Kind | Name | Notes |
|---|---|---|
| state | running | default |
| state | needs-you |  |
| state | stage-failed |  |
| state | finished |  |
| element | Stage chip (`stage-chip`) | Badge |
| element | Needs you badge (`decision-badge`) | Badge |

## Run dashboard (`run-dashboard`)

The existing workstream pipeline dashboard, opened from the chip, with Stop run.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | stop-confirm |  |
| element | One-off header with source worktree (`one-off-header`) | WorkstreamBreadcrumb |
| element | Pipeline card (`pipeline-card`) | PipelineCard |
| element | Stop run (`stop-btn`) | Button |
| element | Stop confirmation (`stop-dialog`) | Dialog |

## Pipeline runs dialog (`run-history`)

List this worktree's past one-off runs with outcome and handoff notes.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | empty |  |
| element | Past run row (`history-row`) | gap |
| element | Handoff note link (`handoff-link`) | Button |

## Gaps

- Run pipeline dialog / Uncommitted files note (`dirty-note`)
- Run pipeline dialog / Live agent / workstream warning (`busy-warning`)
- Pipeline runs dialog / Past run row (`history-row`)
