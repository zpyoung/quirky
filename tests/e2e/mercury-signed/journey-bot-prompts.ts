// Mercury asks before every call to a tool outside its own process, so each Quirky assignment
// call a bot makes on a wake waits for Allow once in that assignment's chat, as it would for you.

import type { Page } from '@stablyai/playwright-test'
import type { BotAssignmentView } from '../../../src/shared/bots/bot-assignment-types'
import { expect } from '../helpers/quirky-app'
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

async function needsYou(page: Page): Promise<Map<string, number>> {
  const listed = await call(page, 'bots.list', {})
  const rows = typeof listed === 'object' && listed !== null ? Reflect.get(listed, 'bots') : null
  const counts = new Map<string, number>()
  for (const row of Array.isArray(rows) ? rows : []) {
    const bot = typeof row === 'object' && row !== null ? Reflect.get(row, 'bot') : null
    const id = typeof bot === 'object' && bot !== null ? Reflect.get(bot, 'id') : null
    const count = typeof row === 'object' && row !== null ? Reflect.get(row, 'needsYou') : null
    if (typeof id === 'string' && typeof count === 'number') {
      counts.set(id, count)
    }
  }
  return counts
}

/**
 * Answers, as you would, the Mercury prompts the fixture bots raise in the chats of their own
 * assignments under `rootId`: Allow once on each prompt for a tool that bot's script calls, from
 * the chat opened through its sidebar tree. Any other prompt is left open and reported by name.
 */
export class AssignmentPromptAnswerer {
  readonly answered = new Map<string, number>()
  readonly unexpected: string[] = []

  constructor(
    private readonly page: Page,
    private readonly bots: readonly PromptedBot[],
    private readonly rootId: string
  ) {}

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

  /** One pass over the bots that need you; prompts not shown yet are answered on a later pass. */
  async tend(): Promise<void> {
    const waiting = await needsYou(this.page)
    const tree = [
      ...(
        await assignmentTree(
          this.page,
          this.bots.map((bot) => bot.botId)
        )
      ).values()
    ]
    for (const bot of this.bots) {
      if ((waiting.get(bot.botId) ?? 0) === 0) {
        continue
      }
      const items = new Set(
        tree
          .filter((view) => view.botId === bot.botId && view.rootAssignmentId === this.rootId)
          .map((view) => view.itemId)
      )
      await this.tendBot(bot, items)
    }
  }

  private async tendBot(bot: PromptedBot, items: ReadonlySet<string>): Promise<void> {
    const { page } = this
    // the tree reads the bot's chats when it opens, so it is reopened to show new ones
    const hide = page.getByRole('button', { name: `Hide ${bot.name} chats`, exact: true })
    if (await hide.isVisible()) {
      await hide.click()
    }
    const rows = await chatsInTree(page, bot.botId)
    await page.getByRole('button', { name: `Show ${bot.name} chats`, exact: true }).click()
    const treeId = await hide.getAttribute('aria-controls')
    const branches = page.locator(`[id="${treeId}"] > ul > li > button`)
    await expect(branches).toHaveCount(rows.length)
    for (const [index, row] of rows.entries()) {
      if (row.sessionId === null || row.itemId === null || !items.has(row.itemId)) {
        continue
      }
      const branch = branches.nth(index)
      await expect(branch).toContainText(row.title)
      await branch.click()
      const chat = page.locator('[data-native-chat-root="true"]').filter({ visible: true }).last()
      await expect(chat).toBeVisible({ timeout: 30_000 })
      for (const card of await chat.locator('[data-chat-ask="approval"]').all()) {
        const allow = card.getByRole('button', { name: 'Allow once', exact: true })
        if ((await allow.count()) === 0 || !(await allow.isEnabled())) {
          continue
        }
        const tool = (await card.getByRole('heading').first().textContent())?.trim() ?? ''
        if (!bot.tools.has(tool)) {
          this.unexpected.push(`${bot.name}: ${tool}`)
          continue
        }
        await allow.click()
        this.answered.set(tool, (this.answered.get(tool) ?? 0) + 1)
      }
    }
  }
}
