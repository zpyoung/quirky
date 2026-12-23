# Screens (mock v1)

## Chat turn (`chat`)

Show what a turn changed and offer Undo next to it.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | mixed |  |
| state | large |  |
| state | undone |  |
| state | partial |  |
| state | running |  |
| state | undo-off |  |
| state | error |  |
| skipped state | empty | a turn that changed nothing shows no card, as today |
| skipped state | loading | the card appears once the turn's changes are known, as today |
| element | Changes card (`changes-card`) | ChangesCard |
| element | View diff (`view-diff`) | Button |
| element | Undo (`undo-turn`) | Button |
| element | Undo one file (`undo-file`) | Button |
| element | File row (`file-row`) | ChangesCard |
| element | Edited by Pi section (`exact-section`) | gap |
| element | Changed during this turn section (`turn-section`) | gap |
| element | Review (`review-button`) | Button |
| element | Show all files (`show-all`) | Button |
| element | Status line (`status-line`) | gap |
| element | Note to Pi (`pi-note`) | gap |

## Undo confirmation (`confirm`)

Say which files an Undo changes before it happens.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | one-file |  |
| state | later-edits |  |
| state | other-writer |  |
| state | unsaved |  |
| skipped state | empty | it only opens when there is something to undo |
| skipped state | loading | files are checked before the dialog opens |
| skipped state | error | a failed undo is reported on the card |
| element | Dialog (`dialog`) | Dialog |
| element | File list (`dialog-files`) | gap |
| element | Warning line (`dialog-warning`) | gap |
| element | Cancel (`dialog-cancel`) | Button |
| element | Undo (`dialog-undo`) | Button |

## Turn changes tab (`diff-tab`)

Review changes made during a turn and choose which to revert.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | other-writer |  |
| state | overlap |  |
| state | reverted |  |
| state | empty |  |
| state | loading |  |
| state | error |  |
| element | Tab title (`tab-title`) | gap |
| element | File list (`tab-files`) | CombinedDiffViewer |
| element | Select all (`select-all`) | Button |
| element | Revert selected (`revert-selected`) | Button |
| element | Change checkbox (`hunk-check`) | Checkbox |
| element | Change (`hunk-diff`) | CombinedDiffViewer |
| element | Created file (`created-file`) | gap |
| element | Delete this file (`delete-created`) | Button |
| element | Warning line (`tab-warning`) | gap |

## Phone (`phone`)

Undo exact edits from the phone and see the rest.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | confirm |  |
| state | undone |  |
| state | offline |  |
| skipped state | empty | a turn that changed nothing shows no card |
| skipped state | loading | the card arrives with the turn |
| skipped state | error | the same message as the desktop card |
| element | Changes card (`phone-card`) | gap |
| element | Undo (`phone-undo`) | gap |
| element | Changed during this turn (`phone-rest`) | gap |
| element | Status line (`phone-status`) | gap |

## Gaps

- Chat turn / Edited by Pi section (`exact-section`)
- Chat turn / Changed during this turn section (`turn-section`)
- Chat turn / Status line (`status-line`)
- Chat turn / Note to Pi (`pi-note`)
- Undo confirmation / File list (`dialog-files`)
- Undo confirmation / Warning line (`dialog-warning`)
- Turn changes tab / Tab title (`tab-title`)
- Turn changes tab / Created file (`created-file`)
- Turn changes tab / Warning line (`tab-warning`)
- Phone / Changes card (`phone-card`)
- Phone / Undo (`phone-undo`)
- Phone / Changed during this turn (`phone-rest`)
- Phone / Status line (`phone-status`)
