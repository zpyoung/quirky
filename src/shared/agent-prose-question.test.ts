import { describe, expect, it } from 'vitest'
import {
  finalProseQuestion,
  finalProseQuestionTitle,
  presentTerminalProseQuestion
} from './agent-prose-question'

const CHOICES = '- A (recommended): Refund only recorded charges.\n- B: Add a reservation method.'
const CHECKS =
  'All 224 backend and 104 frontend tests passed, along with lint, format, and build checks. Nothing was pushed or merged.'

const HEADED_CHOICES = `### Option A — Self-contained link (recommended)

Encode the formation, map and difficulty directly in the URL.

- No backend or database required.
- Links work independently of the sender’s saved formations.
- Complex formations produce longer URLs.

### Option B — Short link backed by a server

Store the formation on a server and generate a short, unique URL.

- Shorter, cleaner links.
- Supports future features like link expiration and revocation.
- Requires hosting, storage and ongoing maintenance.`
const LINK_RECOMMENDATION =
  '**I’d pick A.** It fits the current browser-based prototype and delivers the requested sharing experience with minimal infrastructure.'
const LINK_SUMMARY =
  'Both options would include a **Copy link** button and validate incoming formations before opening them.'
const LINK_QUESTION = '**Which do you prefer, A or B?**'
const LINK_WAIT =
  'I’ll wait for your pick before implementing anything, then mark WRK-18 done once it’s merged.'

describe('finalProseQuestion', () => {
  it('keeps the formation link choice waiting after headed alternatives and a recommendation', () => {
    const message = [
      'WRK-18 asks for a link that opens a formation on the correct map and difficulty, without requiring a file.',
      HEADED_CHOICES,
      LINK_RECOMMENDATION,
      LINK_SUMMARY,
      LINK_QUESTION,
      LINK_WAIT
    ].join('\n\n')

    expect(finalProseQuestion(message)).toBe(LINK_QUESTION)
    expect(
      presentTerminalProseQuestion(
        {
          state: 'done',
          prompt: 'Share a formation with a link',
          agentType: 'codex',
          lastAssistantMessage: message
        },
        5_000
      )
    ).toMatchObject({ state: 'waiting', mainAgent: { state: 'done', stateStartedAt: 5_000 } })
  })

  it.each([
    [HEADED_CHOICES, LINK_QUESTION, LINK_WAIT],
    [
      '### Option A\n\nKeep the cache.\n\n- Fast.\n- Stale risk.',
      '### Option B\n\nDrop it.',
      LINK_QUESTION,
      LINK_WAIT
    ],
    [
      '### Option A\n\nKeep the cache.',
      '### Option B\n\n- Simpler.\n- Slower.',
      LINK_QUESTION,
      LINK_WAIT
    ],
    [
      HEADED_CHOICES.replace(
        'Store the formation on a server and generate a short, unique URL.',
        'I implemented B.'
      ),
      LINK_QUESTION,
      LINK_WAIT
    ],
    [HEADED_CHOICES, LINK_RECOMMENDATION, LINK_QUESTION, LINK_WAIT],
    [HEADED_CHOICES, LINK_RECOMMENDATION, LINK_SUMMARY, LINK_QUESTION, LINK_WAIT, LINK_SUMMARY],
    [HEADED_CHOICES, LINK_RECOMMENDATION, LINK_SUMMARY, LINK_QUESTION, LINK_WAIT, CHECKS],
    [LINK_QUESTION, HEADED_CHOICES, LINK_SUMMARY, LINK_WAIT],
    [HEADED_CHOICES.replaceAll('\n\n', '\n'), LINK_SUMMARY, LINK_QUESTION, LINK_WAIT],
    [
      'WRK-18 asks for a link...',
      '### Option A — Self-contained link\n\nEncode everything in the URL. No backend needed.',
      '### Option B — Short link\n\nStore it on a server and hand out a short URL.',
      "**I'd pick A.** It fits the prototype.",
      LINK_QUESTION,
      "I'll wait for your pick before implementing anything."
    ],
    [
      `${HEADED_CHOICES.replace('### Option B', 'Trade-off: long URLs.\n\n### Option B')}\n\nTrade-off: needs hosting.`,
      LINK_RECOMMENDATION,
      LINK_SUMMARY,
      LINK_QUESTION,
      LINK_WAIT
    ],
    [
      '### Option A\n\nKeep the cache I added.\n\n- fast\n- stale risk',
      '### Option B\n\nDrop it.\n\n- simple\n- slower',
      LINK_QUESTION,
      "I'll wait for your pick."
    ],
    [
      HEADED_CHOICES.replace('- Shorter, cleaner links.', '- Keep the short links I added.'),
      LINK_RECOMMENDATION,
      LINK_SUMMARY,
      LINK_QUESTION,
      LINK_WAIT
    ]
  ])('recognizes bounded headed alternatives: %j', (...paragraphs) => {
    expect(finalProseQuestion(paragraphs.join('\n\n'))).toBe(LINK_QUESTION)
  })

  it.each([
    [
      '### Option A\n\nEncode it in the URL.\n\n### Option B\n\nStore it on a server.',
      'Which do you want?',
      'All tests passed.'
    ],
    [
      '### Option A\n\nEncode it in the URL.\n\n### Option B\n\nStore it on a server.',
      'Which do you want?',
      "I'll wait for your pick."
    ],
    [
      '### Option A\n\n- Works offline? Yes.\n- Long URLs.\n\n### Option B\n\n- Short.\n- Hosting.',
      'Which do you want?',
      'All tests passed.'
    ],
    [
      '### Option 1 was rejected earlier\n\nIt needed a server.',
      'Which of the remaining two do you want?',
      'All tests passed.'
    ]
  ])(
    'keeps earlier option sections from hiding a later numbered choice: %j',
    (earlier, question, ending) => {
      expect(finalProseQuestion(`${earlier}\n\n${question}\n\n1. A\n2. B\n\n${ending}`)).toBe(
        question
      )
    }
  )

  it.each(['### Option A', '## Option B'])(
    'preserves numbered alternatives after invalid headed alternatives: %s',
    (secondHeading) => {
      expect(
        finalProseQuestion(
          `### Option A\n\nKeep the cache.\n\n${secondHeading}\n\nDrop it.\n\n1. A\n2. B\n\nWhich do you prefer?\n\nAll tests passed.`
        )
      ).toBe('Which do you prefer?')
    }
  )

  it('preserves numbered alternatives immediately after an unrelated option heading', () => {
    expect(
      finalProseQuestion(
        '### Option 1 was rejected earlier\n\n1. A\n2. B\n\nWhich do you prefer?\n\nAll tests passed.'
      )
    ).toBe('Which do you prefer?')
  })

  it('preserves numbered alternatives after an unrelated option heading', () => {
    expect(
      finalProseQuestion(
        "## Option A is what the spec says\n\nBut B is cheaper.\n\n1. A thing.\n2. B thing.\n\nWhich do you prefer?\n\nI'll wait for your pick."
      )
    ).toBe('Which do you prefer?')
  })

  it.each([
    [HEADED_CHOICES.split('### Option B')[0], LINK_QUESTION, LINK_WAIT],
    [HEADED_CHOICES.replace('### Option B', '### Option A'), LINK_QUESTION, LINK_WAIT],
    [HEADED_CHOICES.replace('### Option B', '## Option B'), LINK_QUESTION, LINK_WAIT],
    [HEADED_CHOICES, '### Deployment', LINK_QUESTION, LINK_WAIT],
    [
      HEADED_CHOICES,
      LINK_RECOMMENDATION,
      LINK_SUMMARY,
      'The URL stays local.',
      LINK_QUESTION,
      LINK_WAIT
    ],
    [HEADED_CHOICES, LINK_QUESTION, LINK_RECOMMENDATION, LINK_SUMMARY, LINK_WAIT],
    [HEADED_CHOICES, 'I implemented A.', LINK_SUMMARY, LINK_QUESTION, LINK_WAIT],
    [HEADED_CHOICES, 'Result: I used A and pushed it.', LINK_QUESTION, LINK_WAIT],
    [
      '### Option A\n\nKeep the cache.\n\n- Fast.\n\nTrade-off: stale data.',
      '### Option B\n\nDrop it.',
      LINK_RECOMMENDATION,
      LINK_SUMMARY,
      'The URL stays local.',
      LINK_QUESTION,
      LINK_WAIT
    ],
    [
      '### Option A\n\nKeep the cache.\n\n- Fast.\n\nTrade-off: stale data.',
      '### Option B\n\nDrop it.',
      'I implemented B.',
      LINK_QUESTION,
      LINK_WAIT
    ],
    [HEADED_CHOICES, LINK_RECOMMENDATION, 'I made A the default.', LINK_QUESTION, LINK_WAIT],
    [HEADED_CHOICES, LINK_QUESTION, 'I used A and pushed it.'],
    [HEADED_CHOICES, LINK_QUESTION, 'Tests passed. Done and pushed.'],
    [
      '### Option A\n\nDoes this need hosting?\n\n- Short links.\n- Requires storage.',
      LINK_QUESTION,
      LINK_WAIT
    ],
    ['### Option A\n\nNo backend needed.\n\nNo storage needed.', LINK_QUESTION, LINK_WAIT],
    [HEADED_CHOICES, `### ${LINK_QUESTION}`, LINK_WAIT],
    [HEADED_CHOICES, `> ${LINK_QUESTION}`, LINK_WAIT],
    [HEADED_CHOICES, LINK_RECOMMENDATION, LINK_SUMMARY, LINK_WAIT],
    [
      HEADED_CHOICES.replace('### Option B', 'That finishes the audit.\n\n### Option B'),
      LINK_QUESTION,
      LINK_WAIT
    ]
  ])(
    'does not infer a pending choice from unrelated or completed sections: %j',
    (...paragraphs) => {
      expect(finalProseQuestion(paragraphs.join('\n\n'))).toBeNull()
    }
  )

  it.each([
    'Should I also update the docs?',
    '**Which should I use?**',
    'Tests pass. Want me to open the PR, or wait for review?'
  ])('preserves a question in the last paragraph: %s', (question) => {
    expect(finalProseQuestion(`I finished the migration.\n\n${question}`)).toBe(question)
  })

  it.each([
    'I’ll wait for your choice before building, then open one WRK6-2 PR and merge when green.',
    "No code has been pushed. I'll start once you choose."
  ])('keeps the ShopScout notification choice waiting after closing prose: %s', (ending) => {
    const message = `ShopScout can send native macOS notifications without another account or external notification service.

Which approach do you prefer?

1. **Running server only** — alerts work with the browser closed, provided the server is running.
2. **Background login agent** — alerts also work after you close Terminal. I recommend this for your goal.

Both notify you within a few minutes of a detected hit, without increasing search usage.

${ending}`

    expect(finalProseQuestion(message)).toBe('Which approach do you prefer?')
    expect(
      presentTerminalProseQuestion(
        {
          state: 'done',
          prompt: 'Tell me about a watch',
          agentType: 'codex',
          lastAssistantMessage: message
        },
        5_000
      )
    ).toMatchObject({ state: 'waiting', mainAgent: { state: 'done', stateStartedAt: 5_000 } })
  })

  it.each([
    'I’d pick **2** for a more trustworthy baseline. I’ll wait for your answer before building, then open one PR and squash-merge it myself when the required checks are green.',
    "I'd pick **2**. I'll wait for your answer, then build it and tell you when it's done.",
    "I'd pick **2**. I stopped here so you can choose."
  ])('keeps the ShopScout history choice waiting after closing prose: %s', (ending) => {
    const message = `1. **Three previous price readings** — About a week of history at the default schedule, including the starting price. Faster to get going, but more sensitive to unusual prices.

2. **Five previous price readings** — About two weeks of history. A stronger picture of the usual price, but new watches take longer to start alerting.

Both would use the middle price (median) as the baseline, ignore advertised “was” prices, and require the two-hour confirmation you chose. Neither history requirement costs extra searches.

**Which do you prefer, 1 or 2?**

${ending}`

    expect(finalProseQuestion(message)).toBe('**Which do you prefer, 1 or 2?**')
    expect(
      presentTerminalProseQuestion(
        {
          state: 'done',
          prompt: 'Review trusted price alerts',
          agentType: 'codex',
          lastAssistantMessage: message
        },
        5_000
      )
    ).toMatchObject({ state: 'waiting', mainAgent: { state: 'done', stateStartedAt: 5_000 } })
  })

  it.each([
    ['Which do you want?', '1. Keep the retry I added.\n2. Remove it.'],
    [
      'Should I keep going?',
      '1. Yes, finish the migration.\n2. No, revert what we changed so far.'
    ],
    [
      'How should I land this?',
      '1. Merge now. The review is done.\n2. Wait for the second reviewer.\n\nAll 12 tests passed.'
    ],
    [
      'Which do you prefer?',
      '1. **Force-push** over the branch I pushed earlier.\n\n2. **New branch** and a fresh PR.'
    ],
    ['Which should I use?', '1. A thing.\n2. B thing.\n\nAll tests passed, and I ran lint as well.']
  ])(
    'does not mistake option descriptions or check results for a completed choice: %s',
    (question, options) => {
      expect(finalProseQuestion(`${question}\n\n${options}`)).toBe(question)
    }
  )

  it.each([
    `Which should I use?\n\n${CHOICES}\n\nI'll wait for your choice.`,
    `Which should I use?\n\n1) Refund recorded charges.\n\n2) Add a reservation method.\n\nBoth keep the existing API.\n\nI will wait for your decision.`,
    `Which should I use?\n${CHOICES}\n\nBoth keep the existing API.\n\nI'm waiting for your selection.\n\n${CHECKS}`
  ])('finds the choice through closing prose while awaiting a decision', (message) => {
    expect(finalProseQuestion(message)).toBe('Which should I use?')
  })

  it.each([
    `Which should I use?\n\n${CHOICES}\n\nBoth keep the existing API.`,
    `Which should I use?\n\n${CHOICES}\n\nI'll wait for your tests to finish.`,
    `Which should I use?\n\n${CHOICES}\n\nI need your answer before building.`,
    `Which should I use?\n\n${CHOICES}\n\nThe implementation is not done.`,
    `Which should I use?\n\n${CHOICES}\n\nI'll get it done and pushed after you choose.`,
    `Which should I use?\n\n${CHOICES}\n\nOnce the implementation is done, I'll send it.`,
    `Which should I use?\n\n${CHOICES}\n\nI haven't pushed anything.`,
    `Which should I use?\n\n${CHOICES}\n\nIt is not done and pushed.`,
    `Which should I use?\n\n${CHOICES}\n\nIf I used B, the API would stay the same.`,
    `${CHOICES}\n\nI stopped here so you can choose.\n\nWhich should I use?\n\nMy recommendation is A.`,
    `${CHOICES}\n\nAll tests passed, and I ran lint as well.\n\nWhich should I use?\n\nMy recommendation is A.`,
    `Which should I use?\n\n${CHOICES}\n\nBoth preserve the API.\n\nTests passed.\n\nI'll wait for your choice.`,
    `Which should I use?\n\n1. Keep the cache.\n2. Drop it.\n\nBoth keep the existing API.\n\nMy recommendation is 1.\n\n${CHECKS}\n\nBuild succeeded.`,
    `${CHOICES}\nWhich should I use?\n\nMy recommendation is A.`,
    `Which should I use?\n${CHOICES}\n\nMy recommendation is A.`,
    `Which should I use?\n\n1. Yes, keep the cache.\n2. No, drop it.\n\nMy recommendation is 1.`
  ])(
    'keeps an unanswered question through closing prose without a prescribed ending: %s',
    (message) => {
      expect(finalProseQuestion(message)).toBe('Which should I use?')
    }
  )

  it.each(['Which should I use?', '**Which should I use?**', '_Which should I use?_'])(
    'finds a question after the options without a waiting phrase: %s',
    (question) => {
      expect(
        finalProseQuestion(
          `${CHOICES}\n\nBoth keep the existing API.\n\n${question}\n\nMy recommendation is A.`
        )
      ).toBe(question)
    }
  )

  it.each([
    `I found a gap in the approved plan and paused before pushing.\n\nWhich should I use?\n\n${CHOICES}\n\n${CHECKS}`,
    `Which should I use?\n\n${CHOICES}`,
    `Which should I use?\n${CHOICES}\n\n${CHECKS}`,
    'Which should I use?\n\n1) Refund recorded charges.\n\n2) Add a reservation method.'
  ])('keeps a final choice visible before its options and check results', (message) => {
    expect(finalProseQuestion(message)).toBe('Which should I use?')
  })

  it.each([
    `Which should I use?\n\n- A: Refund recorded charges.\n\nI'll wait for your choice.`,
    `Which should I use?\n\nI'll wait for your choice.`,
    `Which should I use?\n\n- A: Refund recorded charges.\n\n${CHECKS}`,
    `Which should I use?\n\nMy recommendation is A.\n\nBoth keep the existing API.\n\nThe implementation will use the same endpoint.`,
    `Which should I use?\n\n${CHOICES}\n\nMy recommendation is A.\n\nBoth keep the existing API.\n\nThe implementation will use the same endpoint.`,
    `${CHOICES}\n\nBoth keep the existing API.\n\nThe implementation will use the same endpoint.\n\nWhich should I use?\n\nMy recommendation is A.`,
    `Which should I use?\n\nBoth keep the existing API.\n\n${CHOICES}\n\nMy recommendation is A.`,
    `## Which should I use?\n\n${CHOICES}\n\nMy recommendation is A.`,
    `> Which should I use?\n\n${CHOICES}\n\nMy recommendation is A.`,
    '## Why was the build failing?\n\nThe lockfile pinned an old version of esbuild.\n\n## What I changed\n\n- Bumped esbuild\n- Regenerated the lockfile\n\nAll checks pass.',
    '> Is the cache safe to drop?\n\nIt is. Nothing reads it after startup, so I removed it.\n\nTests pass.',
    "So which one is faster?\n\nThe second, by about 20% on the large fixture.\n\nI've left both in place and switched the default.",
    'Should the retry be capped?\n\nI capped it at 3 and added a test.\n\n1. src/retry.ts\n2. src/retry.test.ts\n\nAll checks pass.',
    'You asked two things.\n\nDoes the daemon restart cleanly?\n\nIt does now. The socket is removed on exit.\n\nSecond, the log rotation. That is fixed in the same commit.\n\nSummary:\n\n- daemon.ts: remove socket on exit\n- log.ts: rotate at 10 MB\n\nEverything is pushed.',
    'Which should I use?\n\n1. A\n2. B\n\nI used B since it matches the existing code, and pushed it.',
    "Which should I use?\n\n1. A\n2. B\n\nGoing with B. It's done and pushed.",
    `Which should I use?\n\n${CHOICES}\n\nI changed the default to B.`,
    `Which should I use?\n\n${CHOICES}\n\nI've made B the default.`,
    `Which should I use?\n\n${CHOICES}\n\nI set the default to B.`,
    `Which should I use?\n\n${CHOICES}\n\nIt's done.`,
    `Which should I use?\n\n${CHOICES}\n\nI pushed the changes.`,
    `Which should I use?\n\n${CHOICES}\n\nI am done.`,
    `Which should I use?\n\n${CHOICES}\n\nI'll wait for confirmation, but I used B.`,
    `Which should I use?\n\n${CHOICES}\n\nThe change is pushed.`,
    `Which should I use?\n\n${CHOICES}\n\nNothing was pushed, but I used B.`,
    `${CHOICES}\n\nI changed the default to B.\n\nWhich should I use?\n\nMy recommendation is A.`,
    `Which should I use?\n\n${CHOICES}\n\nTests passed. I used B.`,
    `Which should I use?\n\n${CHOICES}\n\nTests passed. Done and pushed.`,
    `Which should I use?\n\n${CHOICES}\n\nTests passed. Nothing was pushed, but I used B.`,
    '## Why was the build failing?',
    '> Is the cache safe to drop?',
    `Which should I use?\n\n${CHOICES}\n\nI chose A and implemented it.`,
    `Which should I use?\n\n${CHOICES}\n\nI chose A.\n\n${CHECKS}`,
    `Which should I use?\n\n${CHOICES}\n\nI'll wait for your choice.\n\nI chose A and implemented it.`,
    `Which should I use?\n\n${CHOICES}\n\nI chose A and implemented it.\n\nI'll wait for your decision on deployment.`,
    `Which should I use?\n\n${CHOICES}\n\nWe've selected A.\n\nI'll wait for your choice on deployment.`,
    `Which should I use?\n\n${CHOICES}\n\nI went with A.\n\nBoth keep the existing API.\n\nI'll wait for your selection on deployment.`,
    `The alternatives are:\n\n${CHOICES}\n\nI'll wait for your choice.`,
    `The alternatives are:\n\n1. Keep the cache (why not?).\n2. Drop it.\n\nBoth keep the existing API.`,
    `**Which should I use?**\n\nI picked A.\n\nBoth keep the existing API.`,
    `Should I use the cache?\n\nYes, it avoids repeated requests.\n\n${CHECKS}`,
    `Should I use the cache?\n\n**Yes**, it avoids repeated requests.\n\n${CHECKS}`,
    `Should I use the cache?\n\n1. **Yes**, it avoids repeated requests.\n\n${CHECKS}`,
    `Which should I use?\n\n1. I chose A.\n\n${CHECKS}`,
    `Which should I use?\n\nWe **chose** A.\n\n${CHECKS}`,
    `Should I use the cache?\n\nNo. The data changes too quickly.`,
    `Why use the cache?\n\nBecause repeated requests are slow.`,
    `Which should I use?\n\nThe answer is A.\n\n${CHECKS}`,
    `Which should I use?\n\nAnswer: A.`,
    `Which should I use?\n\nHow does it work? It keeps recorded charges.\n\n${CHECKS}`,
    `Is this right? I checked, and it is.\n\n${CHOICES}\n\n${CHECKS}`,
    'Run this:\n\n```sh\nwhat? || echo which?\n```',
    'All checks passed.',
    '???'
  ])('does not revive a resolved or non-prose question: %s', (message) => {
    expect(finalProseQuestion(message)).toBeNull()
  })
})

// real avatar and Codex replies that Needs you misread, kept verbatim
const AVATAR_REPORT_WITH_QUESTION = `Digest workstreams: nothing closed. The close preview fails with \`invalid_argument: Invalid input\`. None of them has open work, so there's nothing you need to keep:

- **Merged:** 11 in the service project, plus \`WRK3-3\` in the web project.
- **Never started:** "My week as text", "Copy my week as a summary" and "Weekly summary to paste".

That makes 15 (your 14 and the one in web). You can try closing them from the Workstreams panel.

**Now running**
- **Shorter week summary (WRK2-18):** it comes to 14 lines on this week's data, though some lines are long enough to wrap.[[relayed:itm_01MAJG6TYMXC42KHMBMH3VNY7D]] A Codex is checking it, then it merges and your digest restarts.
- **WRK6-13:** quiet hours is in, so I've started a Codex on it. It will open a pull request and stop there, since you didn't say to merge this one. Should it be checked and merged like the others?`

const AVATAR_CHOICE_FOR_YOU = `ShopScout now picks the better buy and says why in one line. [PR #60](https://github.com/zpyoung/workday-shopscout/pull/60) is merged and WRK6-21 shows done.

- **How it weighs:** the before-tax total counts in favour of listed-new items (10%) and eBay sellers rated 98% or higher with 100+ ratings (5%).[[relayed:itm_01MAJW36S7V81R95YRGE8FEQPC]]
- **To try it:** your running copy isn't updated. Once it is, open a saved Shopping answer and Compare two or three offers. I can have an agent update it, with Facebook left off.
- **One choice for you:** a badly rated eBay seller currently isn't marked down. Should it be?`

const CODEX_LAYOUT_CHOICE = `\`pando list\` currently prints full paths without checking terminal width. At 60 columns, one of your actual worktree paths wraps like this:

\`\`\`text
 /Users/zpyoung/.workday-copy/home/quirky/workspaces/workda
y-pando/changelog-and-help
 Branch: zpyoung/fix-health-reap-config
 Last used: 2h ago
\`\`\`

### Option 1 — Smart truncation (recommended)

Shorten long paths in the middle, preserving the worktree name.

\`\`\`text
 ~/…/workday-pando/changelog-and-help
 Branch: zpyoung/fix-health-reap-config
 Last used: 2h ago
\`\`\`

Easy to scan, fewer lines, but hides part of the path.

### Option 2 — Intelligent wrapping

Break paths at directory boundaries and indent continuation lines.

\`\`\`text
 /Users/zpyoung/.workday-copy/home/quirky/
 workspaces/workday-pando/changelog-and-help
 Branch: zpyoung/fix-health-reap-config
 Last used: 2h ago
\`\`\`

Preserves all information, but takes more vertical space.

Both would adapt automatically to terminal width, handle other long fields, and preserve wide-terminal output and \`--json\` behavior.

**Which do you prefer, 1 or 2?** I'll wait for your choice before creating the worktree, implementing the fix, testing it, and opening a PR.`

const AVATAR_STATUS_NAMING_A_QUESTION = `\`pando open\` now takes the plain folder name ([PR #44](https://github.com/zpyoung/workday-pando/pull/44), merged). Try \`pando open login\`, where \`login\` is a worktree's folder. WRK4-23 is marked done.

- **\`pando list --merged\`:** I told its Claude to bring it onto the new \`main\` before rerunning the check. A Codex review follows.
- **"Why didn't you fire?":** [PR #44 in Runewright](https://github.com/zpyoung/workday-runewright/pull/44) passed its Mac checks, and a Claude is now reviewing it before merge.`

const CODEX_FINISHED_WITH_TIP =
  '**Try it:** Run `pnpm dev`, press `?` anywhere, then Esc. Try it while editing a layout name and during a running wave. The wave should wait while help is open and resume when you close it.'

const CLAUDE_FINISH_REPORT = `The PR is open and I've sent the finish report, so this is the wrap-up: https://github.com/zpyoung/workday-group-chat/pull/51

An agent's post is now held back when there are messages it hasn't been given. It reads them, then posts again or stays quiet. I linked the PR and a note on WRK5-19 and set it to in progress. I didn't merge it; the second agent's review is yours to start.

**Checks on this Mac:** \`npm test\` had 240 passing and 1 skipped (the Chromium panel test; the panel didn't change). \`quirky plugin pack\` packed, and \`mac / test\` passed on the PR. I haven't tried it with live agents, and I didn't touch your running Roundtable.

**Limits to know about:**
- After two holds in a row, the next post goes through so a busy chat can't block an agent. Replies can still cross then.
- An agent may occasionally see a message twice, if a delivery to it was already on its way.
- \`Debate and settle\` is unchanged, because nobody else can post while a debate is running.
- I found a separate problem and didn't fix it. If a debate turn starts with more than about 42,000 characters of unsent backlog, the overflow is marked as seen and that agent never gets it.

**How to try it, after review and merge:**
1. Update the running copy. In the \`feat-group-chat-mvp\` worktree, check out \`origin/main\` detached, run \`npm ci --ignore-scripts\` and \`npm test\`, then run \`quirky plugin dev\` for about 15 seconds.
2. Select a \`workday-group-chat\` workspace, open Roundtable and start a chat with two agents.
3. Ask: "Each of you: what would you build next?" If the second agent tries to post before reading the first answer, its tab shows \`posted: false\` with that answer, and it can then reply with it in mind.`

const PANDO_TRIGGER_CHOICE = `I looked at how Pando works today. It has no command or setting for opening an editor, so you'd get the path from \`pando list\` and open it yourself. It does already have a helper that turns a branch name or a path into a worktree (\`pando note\` uses it), so we can reuse that.

First question: how do you want to trigger it?

- **A. A new command, \`pando open <branch or path>\`.** It works on any worktree you already have, e.g. \`pando open feature-x\`.
- **B. A flag on create, \`pando add feature-x --open\`.** It opens the worktree right after making it, but doesn't help with existing ones.
- **C. Both.**

I'd pick A. It covers the everyday case of jumping back into a worktree, and we can add \`--open\` later if you find yourself wanting it right after \`add\`.

Which one?`

const AVATAR_HIDE_STORES_CHOICE = `ShopScout hide stores: how far back should hiding go? Both options hide the store from new shopping searches (including cached ones), comparisons, both watch checks and alerts. General web search stays as it is, and you can undo it.

- A, from now on (my pick, and Pi-Bolt's): past answers and recorded prices stay as they were.
- B, hide past matches too: it also hides old watch hits and prices, and sets aside saved answers that showed that store, so they can't recommend it again.

Which do you want? You can answer on the card or tell me here. Pi-Bolt is waiting to build.`

describe('finalProseQuestionTitle', () => {
  it.each([
    [
      AVATAR_REPORT_WITH_QUESTION,
      "WRK6-13: quiet hours is in, so I've started a Codex on it. It will open a pull request and stop there, since you didn't say to merge this one. Should it be checked and merged like the others?"
    ],
    [
      AVATAR_CHOICE_FOR_YOU,
      "One choice for you: a badly rated eBay seller currently isn't marked down. Should it be?"
    ],
    [
      CODEX_LAYOUT_CHOICE,
      'Which do you prefer, 1 or 2? Option 1 — Smart truncation (recommended); Option 2 — Intelligent wrapping'
    ],
    [
      PANDO_TRIGGER_CHOICE,
      'First question: how do you want to trigger it? Which one? A. A new command, pando open <branch or path>; B. A flag on create, pando add feature-x --open; C. Both'
    ],
    [
      AVATAR_HIDE_STORES_CHOICE,
      "ShopScout hide stores: how far back should hiding go? Which do you want? A, from now on (my pick, and Pi-Bolt's); B, hide past matches too"
    ],
    [
      'Two ways:\n1. Keep the old page\n2. Replace it\nWhich one?',
      'Which one? 1. Keep the old page; 2. Replace it'
    ],
    [
      'Merged two things:\n\n- Login fix\n- Digest restart\n\nShould I close the workstream?',
      'Should I close the workstream?'
    ],
    [
      'Before I start:\n1. Should I merge #51 first?\n2. Should I also fix the preview?',
      '1. Should I merge #51 first? 2. Should I also fix the preview?'
    ],
    [
      '- Should I delete the old database?\n- Should I restart the digest?',
      'Should I delete the old database? Should I restart the digest?'
    ],
    [
      'Should I merge https://github.com/zpyoung/workday-group-chat/pull/51?',
      'Should I merge https://github.com/zpyoung/workday-group-chat/pull/51?'
    ],
    [
      'The Codex in Pando asks: "Should I delete the old flag?" Tell me and I\'ll pass it on.',
      'The Codex in Pando asks: "Should I delete the old flag?"'
    ],
    [
      'The 13" one is cheaper. Should I pick it? The "Air" is lighter.',
      'The 13" one is cheaper. Should I pick it?'
    ],
    [
      `Which should I use?\n\n${CHOICES}\n\n${CHECKS}`,
      'Which should I use? A (recommended): Refund only recorded charges; B: Add a reservation method'
    ]
  ])('shows the question asked at the end in plain text: %s', (message, title) => {
    expect(finalProseQuestionTitle(message)).toBe(title)
  })

  it.each([
    AVATAR_STATUS_NAMING_A_QUESTION,
    CODEX_FINISHED_WITH_TIP,
    CLAUDE_FINISH_REPORT,
    'The digest is at https://example.com/digest?week=2026-12-23 and it rendered fine.'
  ])(
    'does not ask anything when the only question mark names a thing, a key or a link query: %s',
    (message) => {
      expect(finalProseQuestion(message)).toBeNull()
      expect(finalProseQuestionTitle(message)).toBeNull()
    }
  )

  it.each([
    [
      AVATAR_STATUS_NAMING_A_QUESTION.replace(
        'before merge.',
        'before merge. Should I merge it once the review passes?'
      ),
      '"Why didn\'t you fire?": PR #44 in Runewright passed its Mac checks, and a Claude is now reviewing it before merge. Should I merge it once the review passes?'
    ],
    [
      `${AVATAR_STATUS_NAMING_A_QUESTION}\n\nShould I rename "Why didn't you fire?" to "Explain a miss"? Nothing else is waiting.`,
      'Should I rename "Why didn\'t you fire?" to "Explain a miss"?'
    ],
    [
      `${CODEX_FINISHED_WITH_TIP} Should I also add \`?\` to the help page?`,
      'Try it while editing a layout name and during a running wave. The wave should wait while help is open and resume when you close it. Should I also add ? to the help page?'
    ]
  ])(
    'keeps a real question that quotes a name or has a sentence after it: %s',
    (message, title) => {
      expect(finalProseQuestion(message)).not.toBeNull()
      expect(finalProseQuestionTitle(message)).toBe(title)
    }
  )
})
