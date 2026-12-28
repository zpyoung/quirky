# Screens (mock v3)

## Avatar Workspace (`workspace`)

Review the existing Avatar chat inside the pinned tab. Switch to a separate terminal and return to the conversation.

| Kind | Name | Notes |
|---|---|---|
| state | default | default |
| state | empty |  |
| skipped state | loading | This review focuses on the running Avatar. |
| skipped state | error | This review focuses on the running Avatar. |
| element | Pinned Avatar (`tabs`) | TabGroupSplitNodeTree |
| element | New tab (`new`) | Button |
| element | Avatar conversation (`chat`) | AvatarPane |
| element | Composer (`compose`) | ChatViewSlot |
| element | Minimize (`hide`) | FloatingTerminalWindowControls |
| element | Workspace launcher (`launcher`) | Button |
| element | Rules (`rules`) | AvatarPaneHeader |
| element | Seeing (`context`) | AvatarContextChip |

## Gaps

None.
