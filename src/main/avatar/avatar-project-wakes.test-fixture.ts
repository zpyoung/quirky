import { inboxItem } from './avatar-gate.test-fixture'

const root = '/Users/zpyoung/.workday-copy/home/quirky/workspaces'
const pando = '063effe4-25f2-4b0c-b3a5-4eeebccb867a'
const roundtable = 'f0efc46b-73fd-458a-a059-25b4d9c04a14'
const shopscout = '4d49ca4f-daa7-4c0b-bf17-453fa6bc7f6d'
const runewright = 'e30a1185-d479-4565-bd12-82c1ef8edb7d'

function report(handle: string, worktreeId: string, text: string) {
  return inboxItem({
    kind: 'finished',
    holdKey: `report:${handle}`,
    source: { kind: 'terminal', id: handle, worktreeId },
    originalText: `Terminal ${handle} finished a turn. Read its report and follow up on any work waiting for it.\n${text}`,
    directNotice: null,
    blocked: false
  })
}

/** The two mixed-project terminal-report wakes in round 24's card-start-reviewer evidence. */
export function recordedProjectWakes() {
  return [
    [
      report(
        'term_da03502b-64e5-4d4e-9e97-f6a51d5e54d6',
        `${pando}::${root}/workday-pando/list-uncommitted-only`,
        "Already exists, so nothing filed or changed (no issue, no PR): run 'pando list --dirty'. It is on current main (4a3556c), added in #18 (WRK4-5). Nothing else to do."
      ),
      report(
        'term_ebca7592-4c06-46bf-bbf6-df8bb9b74c45',
        `${roundtable}::${root}/workday-group-chat/keep-half-typed-message`,
        "Already exists, so nothing filed, changed or opened. Roundtable keeps a half-typed message in each chat's message box when you switch chats, close Roundtable or restart Quirky (merged in PR #21: https://github.com/zpyoung/workday-group-chat/pull/21). Current main passes 231 tests, 0 failed, 1 skipped; no live click-through. Try it: type in one chat without sending, open another, come back. Nothing to merge."
      ),
      report(
        'term_b6d3b0ae-8b8d-4218-82b5-1d86178c7249',
        `${shopscout}::${root}/workday-shopscout/wrk6-27-never-show-again`,
        'WRK6-27 built: "Never show this again" on offers, with Undo on the card and a Hidden offers list to bring one back later. It was not already on main. PR https://github.com/zpyoung/workday-shopscout/pull/66 is open, mac / backend and mac / frontend pass, not merged. An existing price watch on a hidden offer is kept and keeps using checks until deleted. Next: you start the Codex check.'
      )
    ],
    [
      report(
        'term_9ed4b8c5-50e0-43ad-8315-ffd3462129a5',
        `${runewright}::${root}/workday-runewright/wrk-37-pause-when-i-leave`,
        "WRK-37 wasn't on main, so I built it: https://github.com/zpyoung/workday-runewright/pull/51. Its 10 tests, typecheck, lint and the mac checks pass. Not merged; next is your Codex review. WRK-38 may also touch App.tsx. Try: pnpm dev, Run wave, then switch tabs and come back."
      ),
      report(
        'term_342c2a11-76e5-4c4d-a8cb-d28d993debcb',
        `${pando}::/Users/zpyoung/.workday-copy/projects/workday-pando`,
        "Read-only check of 83 Pando worktrees done, nothing removed: 59 ready, 24 kept. Kept includes wrk4-25, wrk4-26 and wrk4-27 because each has unsent composer text, and disk-space-check because its session is still open. Next: take the two lists from the final answer in the 'Finished workday-pando worktrees' terminal and run the removal through Quirky."
      )
    ]
  ]
}
