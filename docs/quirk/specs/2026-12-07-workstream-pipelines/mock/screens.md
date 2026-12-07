# Screens (mock v6)

## New workstream (`new-workstream`)

Create a workstream from a name or issue and choose its pipeline, defaulted from the issue kind.

| Kind          | Name                                    | Notes                                                                      |
| ------------- | --------------------------------------- | -------------------------------------------------------------------------- |
| state         | from-bug                                | default                                                                    |
| state         | no-pipeline                             |                                                                            |
| skipped state | error                                   | unchanged from the existing dialog's ticket-already-has-a-workstream error |
| element       | Name or issue (`ticket-input`)          | Input                                                                      |
| element       | Matched issue preview (`issue-preview`) | NewWorkstreamDialog issue preview                                          |
| element       | Pipeline (`pipeline-select`)            | Select                                                                     |
| element       | Stage preview line (`pipeline-preview`) | gap                                                                        |
| element       | Create workstream (`create-btn`)        | Button                                                                     |

## Workstream dashboard (`dashboard`)

See which stage the workstream is in, its gate, and what it waits on; act on stage decisions.

| Kind          | Name                                           | Notes                                                  |
| ------------- | ---------------------------------------------- | ------------------------------------------------------ |
| state         | running                                        | default                                                |
| state         | needs-you                                      |                                                        |
| state         | interactive                                    |                                                        |
| state         | gate-failed                                    |                                                        |
| state         | folder                                         |                                                        |
| state         | done                                           |                                                        |
| skipped state | loading                                        | the dashboard's existing loading skeleton is unchanged |
| element       | Status strip with stage (`status-strip`)       | DashboardStatusStrip                                   |
| element       | Pipeline card (`pipeline-card`)                | Card                                                   |
| element       | Stage list (`stage-list`)                      | gap                                                    |
| element       | Current stage summary (`current-stage`)        | gap                                                    |
| element       | Gate badge (`gate-badge`)                      | Badge                                                  |
| element       | Who's doing it (`cast-line`)                   | gap                                                    |
| element       | Latest handoff note (`handoff-link`)           | gap                                                    |
| element       | Stage decision in Decisions (`stage-decision`) | DecisionsCard                                          |
| element       | Open stage session (`open-session-btn`)        | Button                                                 |
| element       | Pipeline menu (switch, skip) (`pipeline-menu`) | DropdownMenu                                           |

## Stage detail (`stage-detail`)

Everything about one stage: gate results per repo, rounds with their agents, sessions, handoff note, skip.

| Kind          | Name                                   | Notes                                                                                             |
| ------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------- |
| state         | review                                 | default                                                                                           |
| state         | capped                                 |                                                                                                   |
| skipped state | empty                                  | a stage that hasn't started shows only its definition, covered by the dashboard's upcoming stages |
| element       | Gate results per repo (`gate-results`) | gap                                                                                               |
| element       | Rounds (check then fix) (`rounds`)     | gap                                                                                               |
| element       | Cast and why (`cast-detail`)           | gap                                                                                               |
| element       | Handoff note (`handoff-note`)          | gap                                                                                               |
| element       | Skip stage (`skip-btn`)                | Button                                                                                            |
| element       | Round cap decision (`cap-decision`)    | DecisionDetailSheet                                                                               |

## Change pipeline (`switch-pipeline`)

Put a pipeline on a running workstream, or switch to another, and choose the stage to start at.

| Kind    | Name                                           | Notes   |
| ------- | ---------------------------------------------- | ------- |
| state   | default                                        | default |
| element | Pipeline (`switch-select`)                     | Select  |
| element | Start at stage (`start-stage`)                 | gap     |
| element | What happens to earlier stages (`switch-note`) | gap     |
| element | Apply (`switch-confirm`)                       | Button  |

## Settings: Pipelines (`settings-pipelines`)

List, create and edit pipelines in your profile. Every YAML option is editable in the form; the YAML view shows the same file.

| Kind          | Name                                                                                | Notes                                            |
| ------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------ |
| state         | form                                                                                | default                                          |
| state         | yaml                                                                                |                                                  |
| state         | invalid                                                                             |                                                  |
| state         | new-pipeline                                                                        |                                                  |
| skipped state | empty                                                                               | a fresh profile has the Feature and Bug starters |
| element       | Pipeline tabs (`pipeline-list`)                                                     | Tabs                                             |
| element       | Form / YAML (`editor-tabs`)                                                         | ToggleGroup                                      |
| element       | Name, file, default issue kinds, description (`pipeline-meta`)                      | SettingsFormControls                             |
| element       | Pipeline canvas: stages, check/fix rounds, gate diamonds, skip paths (`stage-list`) | gap                                              |
| element       | Skill (unified skill list) (`skill-field`)                                          | Command in Popover                               |
| element       | Prompt (`prompt-field`)                                                             | Textarea                                         |
| element       | Agent, model, effort or rule, with fallbacks (`cast-field`)                         | gap                                              |
| element       | Gate type and its settings (`gate-field`)                                           | Select                                           |
| element       | Rounds: cap, no-progress, check and fix sides (`rounds-field`)                      | gap                                              |
| element       | Inputs from earlier stages (`inputs-field`)                                         | gap                                              |
| element       | Handoff template and approval (`handoff-field`)                                     | Textarea + Switch                                |
| element       | Skip conditions and required (`skip-field`)                                         | gap                                              |
| element       | YAML editor (`yaml-editor`)                                                         | Monaco editor                                    |
| element       | Validation error (`validation`)                                                     | gap                                              |
| element       | Start from starter or blank (`starter`)                                             | gap                                              |

## Quirky Mobile dashboard (`mobile`)

See the stage and what it waits on, and answer stage decisions from the phone.

| Kind    | Name                                 | Notes                                   |
| ------- | ------------------------------------ | --------------------------------------- |
| state   | default                              | default                                 |
| element | Status strip with stage (`m-status`) | WorkstreamDashboardScreen status strip  |
| element | Stage decision card (`m-decision`)   | WorkstreamDashboardScreen decision card |
| element | Handoff note link (`m-handoff`)      | gap                                     |

## Gaps

- New workstream / Stage preview line (`pipeline-preview`)
- Workstream dashboard / Stage list (`stage-list`)
- Workstream dashboard / Current stage summary (`current-stage`)
- Workstream dashboard / Who's doing it (`cast-line`)
- Workstream dashboard / Latest handoff note (`handoff-link`)
- Stage detail / Gate results per repo (`gate-results`)
- Stage detail / Rounds (check then fix) (`rounds`)
- Stage detail / Cast and why (`cast-detail`)
- Stage detail / Handoff note (`handoff-note`)
- Change pipeline / Start at stage (`start-stage`)
- Change pipeline / What happens to earlier stages (`switch-note`)
- Settings: Pipelines / Pipeline canvas: stages, check/fix rounds, gate diamonds, skip paths (`stage-list`)
- Settings: Pipelines / Agent, model, effort or rule, with fallbacks (`cast-field`)
- Settings: Pipelines / Rounds: cap, no-progress, check and fix sides (`rounds-field`)
- Settings: Pipelines / Inputs from earlier stages (`inputs-field`)
- Settings: Pipelines / Skip conditions and required (`skip-field`)
- Settings: Pipelines / Validation error (`validation`)
- Settings: Pipelines / Start from starter or blank (`starter`)
- Quirky Mobile dashboard / Handoff note link (`m-handoff`)
