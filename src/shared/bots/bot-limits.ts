const DAY_MS = 24 * 60 * 60_000

/** A wait with no time set runs out after 7 days, and the item moves to Needs you. */
export const BOT_WAIT_EXPIRY_MS = 7 * DAY_MS
/** The latest a bot may set a wait or reminder. */
export const BOT_WAIT_MAX_DEADLINE_MS = 360 * DAY_MS
/** A waiting item with nothing set to wake it gets one check-back after 3 quiet days. */
export const BOT_CHECK_BACK_MS = 3 * DAY_MS
/** Open waits and reminders a bot may hold at once. */
export const BOT_MAX_OPEN_WAITS = 20
/** Agent turns one item may spend before it pauses and the avatar hears of it. */
export const BOT_ITEM_TURN_CAP = 40
/** Times one item may be woken by a timer before it pauses. */
export const BOT_ITEM_REWAKE_CAP = 10
/** How long a bot chat may stay quiet before the bot reads its home again on the next trigger. */
export const BOT_CHAT_IDLE_MS = 2 * 60 * 60_000
export const BOT_TRIGGER_CHAT_PAGE_SIZE = 5

/** Memory lines a chat loads; the file itself is never cut. */
export const BOT_MEMORY_LINE_CAP = 200
/** The size a tidy-up aims memory at. */
export const BOT_TIDY_UP_TARGET_LINES = 60
/** Lines a tidy-up may add beyond what it removes. */
export const BOT_TIDY_UP_MAX_NEW_LINES = 6
/** Tidy-ups run from 03:00 local time, each bot at its own offset within the hour. */
export const BOT_TIDY_UP_HOUR = 3
/** Journal lines a chat's seed shows. */
export const BOT_SEED_JOURNAL_LINES = 20
/** Characters of one item title, journal field or wait note. */
export const BOT_TEXT_MAX = 120
export const BOT_NAME_MAX = 40
export const BOT_INSTRUCTIONS_MAX = 8000

/** A bot holds its message while you typed in that session this recently, as the avatar does. */
export const BOT_SESSION_USER_ACTIVE_MS = 5 * 60_000
/** One session receives at most one bot message in this window, from all bots together. */
export const BOT_SESSION_MESSAGE_INTERVAL_MS = 5 * 60_000
/** Chat turns a bot reads from an owning session. */
export const BOT_SESSION_READ_TURNS = 20
/** Terminal lines a bot reads from an owning terminal agent. */
export const BOT_SESSION_READ_TERMINAL_LINES = 200
/** How often watched worktrees are put back in the PR refresh queue. */
export const BOT_PR_WATCH_INTERVAL_MS = 2 * 60_000
/** Watched refreshes the feeder queues per tick, so visible refreshes keep part of the shared budget. */
export const BOT_PR_WATCH_MAX_PER_TICK = 6
/** A worktree active this recently is refreshed like an open PR, so a PR opened there is seen quickly. */
export const BOT_PR_WATCH_RECENT_ACTIVITY_MS = 30 * 60_000
/** The least time between two sweeps for worktree-less PRs, across all bots. */
export const BOT_PR_SWEEP_MIN_INTERVAL_MS = 55 * 60_000
/** Your open PRs one listing request of the sweep returns per repo. */
export const BOT_PR_SWEEP_PAGE_SIZE = 100
/** Listing pages the sweep reads per repo, so one sweep lists at most 500 of your PRs there. */
export const BOT_PR_SWEEP_MAX_PAGES = 5
/** PR-event wakes one bot may take in a rolling hour; past that, events are only recorded. */
export const BOT_PR_WAKES_PER_HOUR = 30
/** How long the state of a closed or merged PR is kept for dedupe. */
export const BOT_PR_SNAPSHOT_RETENTION_MS = 7 * DAY_MS
