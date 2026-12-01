# Screens (mock v1)

## New tab menu (`new-tab-menu`)

Start an agent. Chat is one row; every agent row opens a terminal.

| Kind          | Name                                                    | Notes                                                                                             |
| ------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| state         | default                                                 | default                                                                                           |
| state         | chat-default                                            |                                                                                                   |
| state         | ssh                                                     |                                                                                                   |
| skipped state | loading                                                 | rows render from the cached install list; unknown hosts already use the existing check-failed row |
| element       | Chat row (`chat-row`)                                   | DropdownMenu                                                                                      |
| element       | Default engine hint on the Chat row (`chat-row-engine`) | gap                                                                                               |
| element       | Agent rows (terminal) (`agent-rows`)                    | DropdownMenu                                                                                      |
| element       | Disabled Chat row with reason (`chat-unavailable`)      | DropdownMenu                                                                                      |

## New chat (`new-chat`)

Pick engine, model and effort in the composer, then send.

| Kind          | Name                                                      | Notes                                                  |
| ------------- | --------------------------------------------------------- | ------------------------------------------------------ |
| state         | picker-open                                               | default                                                |
| state         | after-send                                                |                                                        |
| state         | no-engines                                                |                                                        |
| skipped state | error                                                     | start failures use the chat view's existing error card |
| element       | Engine column in the model picker (`engine-column`)       | gap                                                    |
| element       | Model column (`model-column`)                             | SettingsChip                                           |
| element       | Engine shown but fixed after first send (`engine-locked`) | gap                                                    |
| element       | No engine installed message (`no-engines-msg`)            | gap                                                    |

## Tabs and sidebar status (`tabs-status`)

Chats read as Chat, with the engine as a badge or detail.

| Kind    | Name                                                                 | Notes       |
| ------- | -------------------------------------------------------------------- | ----------- |
| state   | default                                                              | default     |
| state   | menus                                                                |             |
| element | Chat tab with engine badge (`chat-tab`)                              | gap         |
| element | Terminal agent tab (`terminal-tab`)                                  | gap         |
| element | Sidebar agent row: Chat · Claude Opus (`sidebar-status`)             | gap         |
| element | Continue in Chat (terminal tab menu) (`continue-in-chat`)            | ContextMenu |
| element | Continue in Claude terminal (chat tab menu) (`continue-in-terminal`) | ContextMenu |

## Settings: agents and chat (`settings-agents`)

Default agent can be Chat with a default engine and model; Chat engines controls the picker.

| Kind    | Name                                               | Notes   |
| ------- | -------------------------------------------------- | ------- |
| state   | default                                            | default |
| state   | chat-default                                       |         |
| element | Default agent select (`default-agent`)             | Select  |
| element | Default chat engine and model (`default-engine`)   | Select  |
| element | Chat engines list (`chat-engines`)                 | Switch  |
| element | Experimental pane without Chat UI (`experimental`) | Switch  |

## First launch after update (`upgrade-notice`)

Tell someone who had Chat UI on what moved.

| Kind          | Name                      | Notes                                          |
| ------------- | ------------------------- | ---------------------------------------------- |
| state         | had-chat-ui               | default                                        |
| skipped state | default                   | people who never turned Chat UI on see nothing |
| element       | One-time toast (`notice`) | sonner                                         |

## Phone: new session (`phone-new`)

Updated phone app: one Chat entry, agent rows open terminals.

| Kind    | Name                        | Notes   |
| ------- | --------------------------- | ------- |
| state   | default                     | default |
| element | Chat entry (`phone-chat`)   | gap     |
| element | Agent rows (`phone-agents`) | gap     |

## Gaps

- New tab menu / Default engine hint on the Chat row (`chat-row-engine`)
- New chat / Engine column in the model picker (`engine-column`)
- New chat / Engine shown but fixed after first send (`engine-locked`)
- New chat / No engine installed message (`no-engines-msg`)
- Tabs and sidebar status / Chat tab with engine badge (`chat-tab`)
- Tabs and sidebar status / Terminal agent tab (`terminal-tab`)
- Tabs and sidebar status / Sidebar agent row: Chat · Claude Opus (`sidebar-status`)
- Phone: new session / Chat entry (`phone-chat`)
- Phone: new session / Agent rows (`phone-agents`)
