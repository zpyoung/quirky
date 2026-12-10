# Screens (mock v1)

## Pipeline canvas (`canvas`)

Settings > Pipelines: the Feature pipeline with a Task graph node and a Review node, and the menu that adds them.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | add-menu |  |
| element | Task graph node (`node-task-graph`) | PipelineCanvasStageNode |
| element | Review node (`node-review`) | PipelineCanvasStageNode |
| element | Add stage button (`add-stage-btn`) | Button |
| element | Add stage menu with kinds and the SDD preset (`add-menu`) | DropdownMenu |
| element | SDD preset entry (`sdd-preset`) | DropdownMenu |

## Task graph stage editor (`task-editor`)

Configure a Task graph stage: width, graph approval, gate commands, checkpoints.

| Kind | Name | Notes |
|---|---|---|
| state | tasks-tab | default |
| state | checkpoints-tab |  |
| element | Editor tabs (`tab-strip`) | Tabs |
| element | Max parallel implementers (`width-cap`) | Input |
| element | Require graph approval (`approve-graph`) | Switch |
| element | Implementer cast (`implementer-cast`) | PipelineCastField |
| element | Build, targeted test, test glob, full suite (`gate-cmds`) | Input |
| element | Run gate on CI toggle (`gate-ci`) | Switch |
| element | Checkpoints on/off (`ckpt-toggle`) | Switch |
| element | Max open checkpoints (`ckpt-cap`) | Input |
| element | Checkpoint lens list (`ckpt-lenses`) | gap |

## Review stage editor (`review-editor`)

Configure a Review stage: lenses, exit threshold, round cap, fixers.

| Kind | Name | Notes |
|---|---|---|
| state | lenses-tab | default |
| state | exit-tab |  |
| element | Lens list (`lens-list`) | gap |
| element | One lens: name, skill, cast, ID prefix (`lens-row`) | gap |
| element | Add lens (`add-lens`) | Button |
| element | Highest severity allowed open (`threshold`) | Select |
| element | Round cap (`round-cap`) | Input |
| element | Later rounds review the fix delta (`closure`) | Switch |
| element | Fixer cast and width (`fixer-cast`) | PipelineCastField |

## Stage sheet: Task graph running (`task-sheet`)

Dashboard stage detail for a running Task graph stage: shape, tasks, checkpoints, gates.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | stalled |  |
| state | degraded |  |
| state | empty |  |
| element | Shape: tasks, critical path, width (`shape-summary`) | StageDetailSheet |
| element | Last green commit and gate (`green-head`) | Badge |
| element | Task list (`task-list`) | gap |
| element | Task held by a checkpoint (`task-row-held`) | gap |
| element | Stopped task (`task-row-stopped`) | gap |
| element | Waiting for a free slot (`slot-wait`) | Badge |
| element | Checkpoint row (`ckpt-row`) | gap |
| element | Stage stalled decision (`stall-card`) | DecisionDetailSheet |
| element | Degraded: folder member (`degraded-banner`) | gap |

## Stage sheet: Review round (`review-sheet`)

Dashboard stage detail for a Review stage round: lens status, findings digest with rulings, fix packets.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | lens-blocked |  |
| state | at-cap |  |
| state | clean |  |
| element | Round n of cap, threshold (`round-header`) | StageDetailGateRounds |
| element | Lens status rows (`lens-status`) | gap |
| element | Findings digest table (`digest`) | gap |
| element | Reviewer vs effective severity (`effective-sev`) | Badge |
| element | Veto ruling (`veto-btn`) | Button |
| element | Fix packets (`fix-packets`) | gap |
| element | Round cap decision on the floor (`cap-card`) | DecisionDetailSheet |

## Phone: workstream (`phone`)

Mobile workstream screen: current stage, task status, findings digest, decisions. View and decide only.

| Kind | Name | Notes |
|---|---|---|
| state | task-stage | default |
| state | review-stage |  |
| element | Stage status strip (`status-strip`) | WorkstreamStatusSummary |
| element | Task list, read only (`m-task-list`) | gap |
| element | Findings digest, read only (`m-digest`) | gap |
| element | Decision card (`m-decision`) | NeedsYouRow |

## Gaps

- Task graph stage editor / Checkpoint lens list (`ckpt-lenses`)
- Review stage editor / Lens list (`lens-list`)
- Review stage editor / One lens: name, skill, cast, ID prefix (`lens-row`)
- Stage sheet: Task graph running / Task list (`task-list`)
- Stage sheet: Task graph running / Task held by a checkpoint (`task-row-held`)
- Stage sheet: Task graph running / Stopped task (`task-row-stopped`)
- Stage sheet: Task graph running / Checkpoint row (`ckpt-row`)
- Stage sheet: Task graph running / Degraded: folder member (`degraded-banner`)
- Stage sheet: Review round / Lens status rows (`lens-status`)
- Stage sheet: Review round / Findings digest table (`digest`)
- Stage sheet: Review round / Fix packets (`fix-packets`)
- Phone: workstream / Task list, read only (`m-task-list`)
- Phone: workstream / Findings digest, read only (`m-digest`)
