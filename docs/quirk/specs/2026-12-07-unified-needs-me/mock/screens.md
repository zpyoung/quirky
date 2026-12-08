# Screens (mock v2)

## Needs you panel (desktop) (`panel`)

One docked right-side panel, opened from the titlebar count, listing everything blocking work and the updates worth a look.

| Kind          | Name                                                            | Notes                                                                                                                       |
| ------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| state         | default                                                         | default                                                                                                                     |
| state         | avatar-on                                                       |                                                                                                                             |
| state         | empty                                                           |                                                                                                                             |
| state         | host-unreachable                                                |                                                                                                                             |
| skipped state | loading                                                         | items come from the local host's ledger, already in memory when the window opens; remote hosts use host-unreachable instead |
| element       | Titlebar Needs you count (`titlebar-count`)                     | Badge                                                                                                                       |
| element       | Panel header with Needs you / Recent tabs (`panel-header`)      | Tabs                                                                                                                        |
| element       | Blocking section (`blocking-section`)                           | ScrollArea                                                                                                                  |
| element       | Workstream decision row with inline options (`row-decision`)    | AskOptionQuestion                                                                                                           |
| element       | Permission prompt row with Allow / Deny (`row-permission`)      | SecuritySurface                                                                                                             |
| element       | Irreversible item row (no inline controls) (`row-floor`)        | SecuritySurface                                                                                                             |
| element       | Origin label: project / worktree / agent / host (`row-origin`)  | gap                                                                                                                         |
| element       | Cancel at source (`row-cancel`)                                 | DropdownMenu                                                                                                                |
| element       | Updates section with Clear all (`updates-section`)              | ScrollArea                                                                                                                  |
| element       | FYI row with Done (`row-fyi`)                                   | gap                                                                                                                         |
| element       | Avatar is on it row (not counted) (`held-row`)                  | gap                                                                                                                         |
| element       | Remote host unreachable or older version banner (`host-banner`) | gap                                                                                                                         |

## Expanded item (`expanded`)

Show an item's full context inside the panel so you can answer without leaving, with Go to for the source.

| Kind          | Name                                                                      | Notes                                                              |
| ------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| state         | ask                                                                       | default                                                            |
| state         | permission                                                                |                                                                    |
| state         | ci-failing                                                                |                                                                    |
| skipped state | error                                                                     | a failed answer is shown inline on the item, same as AskCard today |
| element       | Context: question, agent's last lines, or failing check (`context-block`) | AskQuestionFrame                                                   |
| element       | Answer controls (`answer-controls`)                                       | AskFieldControl                                                    |
| element       | Go to source (`go-to`)                                                    | Button                                                             |

## Irreversible item detail (`floor-detail`)

Make you read the reason, evidence and consequence before the controls for anything irreversible or scope-changing.

| Kind          | Name                                            | Notes                    |
| ------------- | ----------------------------------------------- | ------------------------ |
| state         | default                                         | default                  |
| skipped state | empty                                           | only opened from an item |
| element       | Reason, evidence, consequence (`floor-reason`)  | AvatarFloorItemSheet     |
| element       | Approve / Reject with reason (`floor-controls`) | SecuritySurface          |

## Recent (`recent`)

The last 7 days of answered and cleared items, with the answer and who gave it.

| Kind    | Name                                                                 | Notes   |
| ------- | -------------------------------------------------------------------- | ------- |
| state   | default                                                              | default |
| state   | empty                                                                |         |
| element | Recent row: item, answer, answerer, time (`recent-row`)              | gap     |
| element | Answerer chip (you, avatar, rule, terminal, phone) (`answerer-chip`) | Badge   |

## Phone tab (`phone`)

The same two sections on the phone, with the same inline answers.

| Kind    | Name                                                        | Notes                  |
| ------- | ----------------------------------------------------------- | ---------------------- |
| state   | default                                                     | default                |
| state   | empty                                                       |                        |
| element | Phone tab bar with Needs you tab and count (`phone-tabbar`) | MobileSegmentedControl |
| element | Phone blocking row (`phone-row`)                            | AvatarNeedsYouCards    |
| element | Phone updates section (`phone-updates`)                     | gap                    |

## Gaps

- Needs you panel (desktop) / Origin label: project / worktree / agent / host (`row-origin`)
- Needs you panel (desktop) / FYI row with Done (`row-fyi`)
- Needs you panel (desktop) / Avatar is on it row (not counted) (`held-row`)
- Needs you panel (desktop) / Remote host unreachable or older version banner (`host-banner`)
- Recent / Recent row: item, answer, answerer, time (`recent-row`)
- Phone tab / Phone updates section (`phone-updates`)
