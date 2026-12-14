// Mercury asks before every call to a tool outside its own process, so each Quirky assignment
// call a bot makes on a wake waits for Allow once in that assignment's chat, as it would for you.

import type { Locator, Page } from '@stablyai/playwright-test'
import type { BotAssignmentView } from '../../../src/shared/bots/bot-assignment-types'
import { expect } from '../helpers/quirky-app'
import { checkpoint, typedTurnCodes } from './journey-checkpoints'
import type { JourneyMessagesProvider } from './journey-messages-provider'
import { call } from './signed-migration-steps'

/** One fixture bot and the tools its scripted wakes call, the only ones it may be allowed. */
export type PromptedBot = { botId: string; name: string; tools: ReadonlySet<string> }

function viewsOf(listed: unknown): BotAssignmentView[] {
  const assignments =
    typeof listed === 'object' && listed !== null ? Reflect.get(listed, 'assignments') : null
  expect(Array.isArray(assignments), 'bots.assignments returned no list').toBe(true)
  return Array.isArray(assignments) ? assignments : []
}

/** Every assignment the bots carry, as Settings reads them from the host. */
export async function assignmentTree(
  page: Page,
  botIds: string[]
): Promise<Map<string, BotAssignmentView>> {
  const tree = new Map<string, BotAssignmentView>()
  for (const botId of botIds) {
    for (const view of viewsOf(await call(page, 'bots.assignments', { botId }))) {
      tree.set(view.assignmentId, view)
    }
  }
  return tree
}

type ChatRow = { title: string; sessionId: string | null; itemId: string | null }

function chatRow(value: unknown): ChatRow | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const title = Reflect.get(value, 'title')
  const sessionId = Reflect.get(value, 'sessionId')
  const itemId = Reflect.get(value, 'itemId')
  return typeof title === 'string'
    ? {
        title,
        sessionId: typeof sessionId === 'string' ? sessionId : null,
        itemId: typeof itemId === 'string' ? itemId : null
      }
    : null
}

/** The bot's chats in the order its sidebar tree lists them: Home, then the newest first. */
async function chatsInTree(page: Page, botId: string): Promise<ChatRow[]> {
  const listed = await call(page, 'bots.chats', { botId })
  const home = typeof listed === 'object' && listed !== null ? Reflect.get(listed, 'home') : null
  const chats = typeof listed === 'object' && listed !== null ? Reflect.get(listed, 'chats') : null
  const rows = [...(home ? [home] : []), ...(Array.isArray(chats) ? chats : [])].map(chatRow)
  expect(
    rows.every((row) => row !== null),
    'bots.chats answered a chat without a title'
  ).toBe(true)
  return rows.filter((row): row is ChatRow => row !== null)
}

/** The visible chat pane showing `sessionId`, read from the tab the pane names; null if none. */
async function paneShowing(page: Page, sessionId: string): Promise<Locator | null> {
  const panes = page
    .locator('[data-structured-agent-session-overlay-tab-id]')
    .filter({ visible: true })
  const tabIds = await panes.evaluateAll((elements) =>
    elements.map((element) => element.getAttribute('data-structured-agent-session-overlay-tab-id'))
  )
  const sessions = await page.evaluate((ids) => {
    const found: Record<string, string> = {}
    const seen = new Set<object>()
    const visit = (value: unknown, depth: number): void => {
      if (depth > 6 || typeof value !== 'object' || value === null || seen.has(value)) {
        return
      }
      seen.add(value)
      const id = Reflect.get(value, 'id')
      const entityId = Reflect.get(value, 'entityId')
      if (typeof id === 'string' && typeof entityId === 'string' && ids.includes(id)) {
        found[id] = entityId
      }
      for (const child of Object.values(value)) {
        visit(child, depth + 1)
      }
    }
    visit(window.__store?.getState(), 0)
    return found
  }, tabIds)
  const tabId = tabIds.find((id) => id !== null && sessions[id] === sessionId)
  return tabId ? page.locator(`[data-structured-agent-session-overlay-tab-id="${tabId}"]`) : null
}

/** The bot's Home chat on screen: its own session as bots.chats names it, never another chat. */
export async function homeChatPane(page: Page, botId: string): Promise<Locator> {
  const found: { sessionId: string | null; pane: Locator | null } = { sessionId: null, pane: null }
  await expect
    .poll(
      async () => {
        const listed = await call(page, 'bots.chats', { botId })
        const home =
          typeof listed === 'object' && listed !== null ? Reflect.get(listed, 'home') : null
        found.sessionId = chatRow(home)?.sessionId ?? null
        found.pane = found.sessionId === null ? null : await paneShowing(page, found.sessionId)
        return found.pane !== null
      },
      { timeout: 120_000, message: 'the Home chat never showed on screen as its own session' }
    )
    .toBe(true)
  if (found.pane === null) {
    throw new Error('the Home chat never showed on screen as its own session')
  }
  return found.pane
}

/**
 * Allow once, as you would, on each Mercury prompt in `pane` for a tool in `tools`; any other
 * prompt is left open and named in what this returns.
 */
export async function answerPrompts(
  pane: Locator,
  tools: ReadonlySet<string>
): Promise<{ allowed: string[]; unexpected: string[] }> {
  const allowed: string[] = []
  const unexpected: string[] = []
  for (const card of await pane.locator('[data-chat-ask="approval"]').all()) {
    const allow = card.getByRole('button', { name: 'Allow once', exact: true })
    if ((await allow.count()) === 0 || !(await allow.isEnabled())) {
      continue
    }
    const tool = (await card.getByRole('heading').first().textContent())?.trim() ?? ''
    if (!tools.has(tool)) {
      unexpected.push(tool)
      continue
    }
    await allow.click()
    allowed.push(tool)
  }
  return { allowed, unexpected }
}

/**
 * Answers, as you would, the Mercury prompts the fixture bots raise in the chats of their own
 * open assignments under `rootId`: Allow once on each prompt for a tool that bot's script calls,
 * in the chat opened through its sidebar tree once the pane on screen is that chat's session.
 * Any other prompt is left open and reported by name.
 */
export class AssignmentPromptAnswerer {
  readonly answered = new Map<string, number>()
  readonly unexpected: string[] = []

  constructor(
    private readonly page: Page,
    private readonly bots: readonly PromptedBot[],
    private readonly rootId: string
  ) {}

  /** The fixture bot named `name`, with the tools its script calls. */
  named(name: string): PromptedBot {
    const bot = this.bots.find((candidate) => candidate.name === name)
    if (bot === undefined) {
      throw new Error(`no fixture bot is named ${name}`)
    }
    return bot
  }

  /** A reason the journey can't go on, once a prompt it must not answer appeared. */
  refusal(): string | null {
    return this.unexpected.length > 0
      ? `a bot asked to run a tool it isn't scripted to (${this.unexpected.join(', ')})`
      : null
  }

  /** `probe` for a checkpoint, after a pass that answers what the bots wait on. */
  readonly tended =
    (probe: () => Promise<boolean | string> | boolean | string) =>
    async (): Promise<boolean | string> => {
      await this.tend()
      return this.refusal() ?? probe()
    }

  /** One pass over the bots' open assignment chats; a prompt not shown yet waits a pass. */
  async tend(): Promise<void> {
    const botIds = this.bots.map((bot) => bot.botId)
    const tree = [...(await assignmentTree(this.page, botIds)).values()]
    for (const bot of this.bots) {
      const items = new Set(
        tree
          .filter(
            (view) =>
              view.botId === bot.botId &&
              view.rootAssignmentId === this.rootId &&
              view.state === 'open'
          )
          .map((view) => view.itemId)
      )
      if (items.size > 0) {
        await this.tendBot(bot, items)
      }
    }
  }

  private async tendBot(bot: PromptedBot, items: ReadonlySet<string>): Promise<void> {
    const { page } = this
    const live = (await chatsInTree(page, bot.botId)).filter(
      (row): row is ChatRow & { sessionId: string } =>
        row.sessionId !== null && row.itemId !== null && items.has(row.itemId)
    )
    if (live.length === 0) {
      return
    }
    // the tree reads the bot's chats when it opens, so it is reopened to show new ones
    const hide = page.getByRole('button', { name: `Hide ${bot.name} chats`, exact: true })
    if (await hide.isVisible()) {
      await hide.click()
    }
    await page.getByRole('button', { name: `Show ${bot.name} chats`, exact: true }).click()
    const treeId = await hide.getAttribute('aria-controls')
    // the tree fetches its chats only once it mounts, showing Loading… until they arrive
    const tree = page.locator(`[id="${treeId}"]`)
    await expect(tree.locator(':scope > ul')).toBeVisible()
    await expect(tree.getByRole('alert'), `${bot.name}'s chats failed to load`).toHaveCount(0)
    for (const row of live) {
      const pane = await this.openChat(treeId, row.title, row.sessionId)
      if (pane === null) {
        continue
      }
      const { allowed, unexpected } = await answerPrompts(pane, bot.tools)
      this.unexpected.push(...unexpected.map((tool) => `${bot.name}: ${tool}`))
      for (const tool of allowed) {
        this.answered.set(tool, (this.answered.get(tool) ?? 0) + 1)
      }
    }
  }

  /**
   * Opens the tree branch that shows `sessionId`, trying each branch titled `title` until the
   * pane on screen is that session; null when none is yet, so a later pass tries again.
   */
  private async openChat(
    treeId: string | null,
    title: string,
    sessionId: string
  ): Promise<Locator | null> {
    const titled = this.page
      .locator(`[id="${treeId}"] > ul > li > button`)
      .filter({ hasText: title })
    for (const branch of await titled.all()) {
      await branch.click()
      const found: { pane: Locator | null } = { pane: null }
      const shown = await expect
        .poll(async () => (found.pane = await paneShowing(this.page, sessionId)) !== null, {
          timeout: 5_000
        })
        .toBe(true)
        .then(
          () => true,
          () => false
        )
      if (shown && found.pane !== null) {
        return found.pane
      }
    }
    return null
  }
}

/**
 * Waits, answering the bots' prompts, until the host holds one checks entry on the judged
 * implementation and, on a pass, the monitor is done. A completion the host refused, such as one
 * naming a revision that moved, fails at once: the turn names the exact revision and never retries.
 */
export async function checksRecorded(
  page: Page,
  provider: JourneyMessagesProvider,
  prompts: AssignmentPromptAnswerer,
  judged: {
    botIds: string[]
    implementId: string
    monitorId: string
    scenario: string
    title: string
    verdict: string
  }
): Promise<void> {
  const codes = () => typedTurnCodes(provider, judged.scenario, judged.title)
  const views = async () => {
    const tree = await assignmentTree(page, judged.botIds)
    const evidence = tree.get(judged.implementId)?.evidence ?? []
    return { monitor: tree.get(judged.monitorId), evidence }
  }
  await checkpoint(
    provider,
    'the Shepherd recorded the reported checks',
    prompts.tended(async () => {
      const { monitor, evidence } = await views()
      const refused = codes()
        .slice(5)
        .find((code) => code !== 'ok')
      return refused !== undefined
        ? `its monitor's completion was refused (${refused})`
        : evidence.filter((entry) => entry.kind === 'checks').length === 1 &&
            (judged.verdict === 'fail' || monitor?.state === 'done')
    }),
    async () => {
      const { monitor, evidence } = await views()
      const states = evidence.map((entry) => `${entry.kind}:${entry.state}`)
      return { monitor: monitor?.state, evidence: states, report: codes() }
    },
    120_000
  )
  // read, worktree, the refused wrong head, the checks, a fresh read, and on a pass the completion
  const expected = ['ok', 'ok', 'refused:avatar_verb_refused', 'ok', 'ok', 'ok']
  expect(codes()).toEqual(expected.slice(0, judged.verdict === 'pass' ? 6 : 5))
}
