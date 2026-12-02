# Screens (mock v1)

## Composer skill menu (`composer-menu`)

The `/` menu in a desktop native chat, the same on every engine.

| Kind          | Name                                                                   | Notes                                                                |
| ------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------- |
| state         | default                                                                | Codex chat; commands, then skills with source tags                   |
| state         | clash                                                                  | two different skills share a name                                    |
| state         | fallback                                                               | engine with no way to take extra skills; skills are pick-to-use      |
| state         | pending                                                                | skill changes waiting for the chat's next start                      |
| skipped state | loading                                                                | the catalog is already published with the chat, as the menu is today |
| skipped state | empty                                                                  | the Skills group hides when it has no rows, as it does today         |
| element       | Menu (`menu`)                                                          | SuggestionList                                                       |
| element       | Plugin skill row (`row-plugin`)                                        | SuggestionList                                                       |
| element       | Project skill row (`row-project`)                                      | SuggestionList                                                       |
| element       | Personal skill row (`row-personal`)                                    | SuggestionList                                                       |
| element       | Quirky skill row (`row-quirky`)                                        | SuggestionList                                                       |
| element       | Source tag (`tag-plugin`, `tag-project`, `tag-personal`, `tag-quirky`) | Badge                                                                |
| element       | Engine chip (`engine-chip`)                                            | SettingsChip                                                         |
| element       | Clash row (`row-clash`)                                                | SuggestionList                                                       |
| element       | Clash marker with both paths (`clash-tag`)                             | Badge + Tooltip                                                      |
| element       | Clash note (`clash-note`)                                              | gap                                                                  |
| element       | Pick-to-use note (`fallback-note`)                                     | gap                                                                  |
| element       | Pick-to-use row and marker (`row-pointer`, `ptr-tag`)                  | SuggestionList + Badge                                               |
| element       | Pending note (`pending-note`)                                          | gap                                                                  |

## Transcript (`transcript`)

The engine-neutral row that records a skill ran.

| Kind          | Name                                        | Notes                                           |
| ------------- | ------------------------------------------- | ----------------------------------------------- |
| state         | picked                                      | default; the owner picked the skill             |
| state         | agent-picked                                | the agent chose the skill on its own            |
| skipped state | error                                       | a skill that fails to load never produces a row |
| element       | User bubble with skill pill (`user-bubble`) | existing message bubble                         |
| element       | Used skill row (`used-row`)                 | gap                                             |
| element       | SKILL.md viewer                             | SkillDetailDialog                               |

## Skills page sharing switch (`skill-detail`)

A per-skill "Share with other engines" switch, on by default.

| Kind          | Name                                              | Notes                                  |
| ------------- | ------------------------------------------------- | -------------------------------------- |
| state         | default                                           | every skill shared                     |
| state         | off                                               | one skill not shared                   |
| skipped state | empty                                             | the Skills page's existing empty state |
| element       | Skill list (`skill-list`)                         | SkillsList / SkillRow                  |
| element       | Share switch (`share-switch`, `share-switch-off`) | Switch                                 |
| element       | Sharing hint (`share-hint`)                       | gap                                    |
| element       | Off hint naming engines that keep it (`off-hint`) | gap                                    |

## Phone composer menu (`phone-menu`)

| Kind    | Name                             | Notes                        |
| ------- | -------------------------------- | ---------------------------- |
| state   | default                          | Codex chat                   |
| element | Skill sheet (`phone-sheet`)      | MobileNativeChatComposerMenu |
| element | Skill row with tag (`phone-row`) | MobileNativeChatComposerMenu |

## Phone transcript (`phone-transcript`)

| Kind    | Name                              | Notes |
| ------- | --------------------------------- | ----- |
| state   | default                           |       |
| element | Used skill row (`phone-used-row`) | gap   |
