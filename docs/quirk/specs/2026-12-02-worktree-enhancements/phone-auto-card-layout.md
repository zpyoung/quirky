# Auto card layout on the phone: evaluation

FAB-192, [#767](https://github.com/zpyoung/quirky/issues/767). The desktop's Auto layout is SC-15 and SC-16 in [logic.md](./logic.md).

## Finding

Auto helps on a phone, but only for some list lengths, so it ships as an opt-in and Detailed stays the default.

- **It helps over a narrow range**: about 10 to 13 workspaces on a phone in portrait, 8 to 10 on a small phone and 18 to 24 on a tablet. There every workspace stays on screen, and the ones that matter most keep their branch and agent rows.
- **Below that it matches Detailed**, because every card fits expanded.
- **Above that it matches Compact**, because even the compact list scrolls. A phone in landscape gets there at four workspaces.
- **It does not hide actions or move cards on its own**, given the rules under [Movement](#movement).

## How much fits

These numbers are modelled, not measured on a device ([one screen has been measured](#measured) in CI). They come from the row, header and agent styles at default text size (a 17pt title line) and an estimate of the header, safe areas and the room kept under the last row. `mobile/src/worktree/auto-card-layout-fit.test.ts` runs the shipped fit on the same lists, so the "expanded" numbers can't drift from the code.

The lists hold one project: two workspaces that need you, two with a working agent, one selected, and the rest quiet. The fit keeps 24pt free, as on the desktop.

Cards Auto expands:

| Screen                 | Room for the list | 6   | 8   | 10  | 12  | 18  |
| ---------------------- | ----------------- | --- | --- | --- | --- | --- |
| Small phone, 375 × 667 | 480pt             | 6   | 5   | 3   | 0   | 0   |
| Phone, 393 × 852       | 575pt             | 6   | 8   | 6   | 3   | 0   |
| Phone, text at 150%    | 575pt             | 6   | 4   | 2   | 0   | 0   |
| Phone in landscape     | 205pt             | 0   | 0   | 0   | 0   | 0   |
| Tablet, portrait       | 1000pt            | 6   | 8   | 10  | 12  | 14  |

Whole cards on screen without scrolling, on the 393 × 852 phone:

| Workspaces | Detailed | Compact | Auto                   |
| ---------- | -------- | ------- | ---------------------- |
| 8          | 8        | 8       | 8, all expanded        |
| 10         | 9        | 10      | 10, 6 of them expanded |
| 12         | 9        | 12      | 12, 3 of them expanded |
| 18         | 9        | 14      | 14, none expanded      |

## What was checked

| Concern                 | Result                                                                                                                                                                                                      |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Priority                | The desktop's rule, from the same function: selected, needs you, working, then list order. List order never changes.                                                                                        |
| Narrow and wide         | The fit uses the list's real height, so the tablet sidebar and the phone list follow the same rule.                                                                                                         |
| Larger text             | The list measures a title line and fits again when it changes. That also covers Android's text zoom inside the page, which the page's window size does not report.                                          |
| Rotation                | It fits again for the new window. Turning back gives the same cards.                                                                                                                                        |
| Updates while scrolling | A fit waits until the finger lifts and the list has been still for 150ms.                                                                                                                                   |
| Scroll position         | A card is only ever expanded when the whole list fits, so a list you can scroll has none to collapse and stays where it was.                                                                                |
| Selected row            | It expands first. While any card is expanded the whole list is on screen, so the selected row is too.                                                                                                       |
| Actions                 | Tap, long press, swipe and the child toggle work in both sizes. The room under the last row keeps the new-workspace button off every card. Tapping one agent needs an expanded card, as it does in Compact. |
| Manual layout           | Choosing Auto writes only to this phone. The shared Detailed or Compact choice and the shared card properties stay as they are, and choosing the layout already in force returns to it unchanged.           |
| Folder workspaces       | They are fitted like any other row.                                                                                                                                                                         |

## Movement

Cards fit again when a workspace arrives or leaves, a group folds, the view, its filters or sort changes, the card properties change, the window changes, or the text size changes. They do not when an agent changes state, another workspace is selected, a banner appears, or the search bar and its keyboard open. Tag edits never do on their own: chips sit on the title line, and only an edit that moves a workspace in or out of the list changes the fit.

Each change is fitted at once from known or estimated heights, then corrected from measured heights at most three times. A correction waits for the cards to be drawn, however late, because their heights arrive only then.

## Limits

- **Shared Compact hides more than the branch.** Choosing Compact on the desktop also turns off agent activity in the shared card properties. Auto shows the shared properties as they are, so over an untouched Compact layout an expanded card adds only its branch line.
- **A new selection waits.** The newly selected card expands at the next fit, as on the desktop.
- **A growing card can make the list scroll.** Agents that arrive in an expanded card don't trigger a fit; the next change does.
- **The desktop's Auto doesn't turn on the phone's.** The two screens differ too much for one choice to suit both.
- **Mixed versions.** An older host's page has no Auto option. A newer host's page in an older phone app says on the Card layout page that the choice can't be saved, because that app would drop it.
- **The experimental card style has one look**, so Auto does nothing there.

## Measured

`tests/e2e/phone-auto-card-layout.spec.ts` drives the built phone page in a hidden window. [CI run 51759896229](https://github.com/zpyoung/quirky/actions/runs/51759896229) was the first to render it, in Chromium on Linux at 390 × 844 with no safe areas, on the list modelled above.

| Height               | Modelled | Measured |
| -------------------- | -------- | -------- |
| Room for the list    | 575      | 698      |
| Section header       | 30       | 30       |
| Compact card         | 37       | 38       |
| Expanded quiet card  | 52       | 51       |
| Expanded, with agent | 72       | 70       |

- **The card heights hold up.** The room doesn't compare: the model leaves space for safe areas, which this window doesn't have. A phone with them expands fewer cards than the counts below.
- **12 workspaces**: 10 expanded, in priority order, with the whole list on screen and the new-workspace button clear of every card. An agent that started asking moved nothing.
- **13 workspaces on its side**: none expanded, and the list scrolls.
- **30 workspaces**: none expanded, and the scroll position held when one more arrived.
- **The choice** is on the Card layout page, was saved on the phone and sent no settings change to the host.

## Not yet verified

- The spec failed at the turn back to portrait. The hidden window draws about once a second, and the fit had stopped waiting before the 13th workspace's list was drawn, so it kept 8 cards expanded where 7 fit; the turn corrected it. The fit now waits for that drawing. The turn back and larger text still need a passing run.
- No phone or simulator has rendered this, so real safe areas, system fonts, Android's text zoom and touch are unchecked. Waiting for a finger to lift is covered by unit tests only.
