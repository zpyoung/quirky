# Screens (mock v2)

## Left sidebar: Bots section (`bots-sidebar`)

List bots under Worktrees with status, fold each bot open to its chats tree (Home, job chats, worker rows), and start a new bot.

| Kind          | Name                                                                 | Notes                                                           |
| ------------- | -------------------------------------------------------------------- | --------------------------------------------------------------- |
| state         | default                                                              | default                                                         |
| state         | empty                                                                |                                                                 |
| state         | paused                                                               |                                                                 |
| skipped state | loading                                                              | served from the local bot store, read at window load            |
| skipped state | error                                                                | a store read failure uses the sidebar's existing error boundary |
| element       | Bots section header with search, options and + (`bots-header`)       | gap                                                             |
| element       | + menu: New bot (`new-menu`)                                         | DropdownMenu                                                    |
| element       | Bot row: picture, name, age, activity line (`bot-row`)               | gap                                                             |
| element       | Fold strip with status mark (spinner or attention dot) (`fold-mark`) | gap                                                             |
| element       | Chats tree under a bot (`chats-tree`)                                | gap                                                             |
| element       | Chat row: origin glyph, title, second line, counts (`chat-row`)      | gap                                                             |
| element       | Worker row under a chat (`worker-row`)                               | gap                                                             |
| element       | Show N older (`older-chats`)                                         | gap                                                             |
| element       | Bot hover card with needs-you and Open Home (`hover-card`)           | HoverCard                                                       |
| element       | Empty section card (`empty-card`)                                    | Card                                                            |
| element       | Pause all bots (options menu) (`pause-all`)                          | DropdownMenu                                                    |

## Bot open: Home chat and Home panel (`bot-home`)

Talk to the bot in its Home chat tab while the right panel shows what needs you, items in progress and waiting, and upcoming timers.

| Kind    | Name                                                                          | Notes             |
| ------- | ----------------------------------------------------------------------------- | ----------------- |
| state   | default                                                                       | default           |
| state   | running                                                                       |                   |
| state   | first-screen                                                                  |                   |
| state   | paused                                                                        |                   |
| element | Home tab with bot pill (`home-tab`)                                           | gap               |
| element | Home chat transcript (`home-chat`)                                            | NativeChatView    |
| element | Composer (your messages count as your instruction) (`composer`)               | NativeChatView    |
| element | Panel header: picture, name, status line, filter, gear, more (`panel-header`) | gap               |
| element | Right sidebar tabs: Home, Chats (`panel-tabs`)                                | ActivityBarButton |
| element | Needs you group (`needs-you-group`)                                           | gap               |
| element | Item row: status glyph, number, title, age (`item-row`)                       | gap               |
| element | In progress, Waiting, folded Planned and Closed (`items-groups`)              | Collapsible       |
| element | Upcoming: schedules, waits, memory upkeep (`upcoming`)                        | gap               |
| element | Paused banner with Resume (`paused-banner`)                                   | gap               |
| element | First screen: setup steps and getting to know your setup (`first-screen`)     | gap               |

## Item view (`item-view`)

Open one item from the Home panel: what it is, its chat, its activity, and any question or held action.

| Kind          | Name                                                                     | Notes                                               |
| ------------- | ------------------------------------------------------------------------ | --------------------------------------------------- |
| state         | needs-you                                                                | default                                             |
| state         | outsider                                                                 |                                                     |
| state         | waiting                                                                  |                                                     |
| state         | closed                                                                   |                                                     |
| skipped state | empty                                                                    | an item exists only once the bot takes something on |
| element       | Sticky header: item number, chat, status, links (`item-header`)          | gap                                                 |
| element       | Question with quick replies, recommended starred, Other (`ask-card`)     | NeedsYouAnswerControls                              |
| element       | Also in the avatar's batch; answering anywhere clears it (`avatar-note`) | gap                                                 |
| element       | Outsider floor badge (`outsider-badge`)                                  | Badge                                               |
| element       | Asker's original words, fenced (`asker-words`)                           | gap                                                 |
| element       | Held action (`held-action`)                                              | AvatarActionRow                                     |
| element       | Activity list (`item-activity`)                                          | gap                                                 |
| element       | Journal line written on close (`journal-line`)                           | gap                                                 |
| element       | Comment box with stepper (`comment-box`)                                 | Textarea                                            |

## Bot settings (in the right panel) (`bot-settings`)

See and change the bot's agent, schedule, soul and memory, and access; access changes need your confirmation.

| Kind    | Name                                                                | Notes               |
| ------- | ------------------------------------------------------------------- | ------------------- |
| state   | default                                                             | default             |
| state   | memory                                                              |                     |
| state   | access                                                              |                     |
| element | Agent group: Claude, model, Active (`settings-agent`)               | gap                 |
| element | Schedule group: recurring runs, memory upkeep (`settings-schedule`) | gap                 |
| element | Soul and memory group (`settings-soul`)                             | gap                 |
| element | Memory fact with source (`memory-line`)                             | gap                 |
| element | Proposed line from an outsider job (`memory-proposal`)              | gap                 |
| element | Last tidy-up with Undo (`tidy-history`)                             | gap                 |
| element | Who can ask (`who-may-ask`)                                         | gap                 |
| element | Tools (fixed: Quirky tool, bot role) (`tools`)                      | gap                 |
| element | Rules scoped to this bot (`bot-rules`)                              | AvatarRuleScopeChip |
| element | Change access, needs your confirmation (`edit-access`)              | Button              |

## Avatar pane with bot items (`avatar-pane`)

How bot work shows in the avatar: drafting a new bot for your confirmation, a bot's question in a batch, and a settled row.

| Kind    | Name                                                            | Notes            |
| ------- | --------------------------------------------------------------- | ---------------- |
| state   | create-confirm                                                  | default          |
| state   | bot-question                                                    |                  |
| state   | settled                                                         |                  |
| element | New bot draft: soul and access word for word (`bot-draft-card`) | gap              |
| element | Create bot / Edit / Cancel (`confirm-btn`)                      | Button           |
| element | Batch card with a bot's question (`batch-card`)                 | AvatarBatchCard  |
| element | Origin label: bot and item (`bot-origin`)                       | gap              |
| element | Settled for you row with Reopen (`settled-row`)                 | AvatarSettledRow |

## Phone: bots list, bot panel, item page (`phone`)

Find bots, see a bot's items and chats, and answer a bot's question from Quirky Mobile.

| Kind    | Name                                                          | Notes               |
| ------- | ------------------------------------------------------------- | ------------------- |
| state   | bots-list                                                     | default             |
| state   | items-tab                                                     |                     |
| state   | item-page                                                     |                     |
| element | Bots section with + (`phone-bots-section`)                    | gap                 |
| element | Bot row: picture, name, newest line, age (`phone-bot-row`)    | gap                 |
| element | Bot panel tabs: Items, Chats (`phone-panel-tabs`)             | gap                 |
| element | Item row (`phone-item-row`)                                   | gap                 |
| element | Answer card in place of the comment box (`phone-answer-card`) | AvatarNeedsYouCards |

## Gaps

- Left sidebar: Bots section / Bots section header with search, options and + (`bots-header`)
- Left sidebar: Bots section / Bot row: picture, name, age, activity line (`bot-row`)
- Left sidebar: Bots section / Fold strip with status mark (spinner or attention dot) (`fold-mark`)
- Left sidebar: Bots section / Chats tree under a bot (`chats-tree`)
- Left sidebar: Bots section / Chat row: origin glyph, title, second line, counts (`chat-row`)
- Left sidebar: Bots section / Worker row under a chat (`worker-row`)
- Left sidebar: Bots section / Show N older (`older-chats`)
- Bot open: Home chat and Home panel / Home tab with bot pill (`home-tab`)
- Bot open: Home chat and Home panel / Panel header: picture, name, status line, filter, gear, more (`panel-header`)
- Bot open: Home chat and Home panel / Needs you group (`needs-you-group`)
- Bot open: Home chat and Home panel / Item row: status glyph, number, title, age (`item-row`)
- Bot open: Home chat and Home panel / Upcoming: schedules, waits, memory upkeep (`upcoming`)
- Bot open: Home chat and Home panel / Paused banner with Resume (`paused-banner`)
- Bot open: Home chat and Home panel / First screen: setup steps and getting to know your setup (`first-screen`)
- Item view / Sticky header: item number, chat, status, links (`item-header`)
- Item view / Also in the avatar's batch; answering anywhere clears it (`avatar-note`)
- Item view / Asker's original words, fenced (`asker-words`)
- Item view / Activity list (`item-activity`)
- Item view / Journal line written on close (`journal-line`)
- Bot settings (in the right panel) / Agent group: Claude, model, Active (`settings-agent`)
- Bot settings (in the right panel) / Schedule group: recurring runs, memory upkeep (`settings-schedule`)
- Bot settings (in the right panel) / Soul and memory group (`settings-soul`)
- Bot settings (in the right panel) / Memory fact with source (`memory-line`)
- Bot settings (in the right panel) / Proposed line from an outsider job (`memory-proposal`)
- Bot settings (in the right panel) / Last tidy-up with Undo (`tidy-history`)
- Bot settings (in the right panel) / Who can ask (`who-may-ask`)
- Bot settings (in the right panel) / Tools (fixed: Quirky tool, bot role) (`tools`)
- Avatar pane with bot items / New bot draft: soul and access word for word (`bot-draft-card`)
- Avatar pane with bot items / Origin label: bot and item (`bot-origin`)
- Phone: bots list, bot panel, item page / Bots section with + (`phone-bots-section`)
- Phone: bots list, bot panel, item page / Bot row: picture, name, newest line, age (`phone-bot-row`)
- Phone: bots list, bot panel, item page / Bot panel tabs: Items, Chats (`phone-panel-tabs`)
- Phone: bots list, bot panel, item page / Item row (`phone-item-row`)
