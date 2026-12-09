import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BOTS_HOME_DIRECTORY } from '../../shared/avatar/avatar-home-paths'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { folderWorkspaceKey } from '../../shared/workspace-scope'
import {
  journalLine,
  journalMonth,
  recentJournalLines,
  withJournalLine
} from '../../shared/bots/bot-journal'
import { BOT_MEMORY_SEED } from '../../shared/bots/bot-memory-lines'
import { withFiledLines } from '../../shared/bots/bot-tidy-up'
import type { BotDefinition, BotItem } from '../../shared/bots/bot-types'
import type { AvatarHomeRuntime } from '../avatar/avatar-home'

export const BOTS_GROUP_NAME = 'Bots'

/** A bot's home: a folder workspace holding SOUL.md, MEMORY.md and memory/ (journal, archive, topics). */
export type BotHome = {
  folderWorkspaceId: string
  workspaceKey: WorkspaceKey
  folderPath: string
}

export function botHomesParent(profileDirectory: string): string {
  return join(profileDirectory, BOTS_HOME_DIRECTORY, 'homes')
}

/** The folder is named by the bot's id, so a rename never moves the home. */
export function botHomePath(profileDirectory: string, botId: string): string {
  return join(botHomesParent(profileDirectory), botId.toLowerCase())
}

async function readOptional(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

/** Writes through a temp file and rename, so a reader never sees half a file. */
async function writeWhole(path: string, content: string): Promise<void> {
  const temp = `${path}.${process.pid}.tmp`
  await writeFile(temp, content, 'utf8')
  await rename(temp, path)
}

function soulText(bot: BotDefinition): string {
  return `# ${bot.name}\n\n${bot.instructions.trim()}\n`
}

/**
 * Finds or creates the bot's home folder, its files and its folder workspace under the hidden
 * Bots group. SOUL.md follows the confirmed definition; MEMORY.md is seeded once and never
 * overwritten here. Safe to call on every start.
 */
export async function ensureBotHome(
  runtime: AvatarHomeRuntime,
  profileDirectory: string,
  bot: BotDefinition
): Promise<BotHome> {
  const parentPath = botHomesParent(profileDirectory)
  const folderPath = botHomePath(profileDirectory, bot.id)
  await mkdir(join(folderPath, 'memory', 'journal'), { recursive: true })
  const soulPath = join(folderPath, 'SOUL.md')
  const soul = soulText(bot)
  if ((await readOptional(soulPath)) !== soul) {
    await writeWhole(soulPath, soul)
  }
  const memoryPath = join(folderPath, 'MEMORY.md')
  if ((await readOptional(memoryPath)) === null) {
    await writeFile(memoryPath, BOT_MEMORY_SEED, { encoding: 'utf8', flag: 'wx' }).catch(
      (error: unknown) => {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
          throw error
        }
      }
    )
  }
  const home = (id: string): BotHome => ({
    folderWorkspaceId: id,
    workspaceKey: folderWorkspaceKey(id),
    folderPath
  })
  const existing = runtime.listFolderWorkspaces().find((entry) => entry.folderPath === folderPath)
  if (existing) {
    return home(existing.id)
  }
  const group =
    runtime.listProjectGroups().find((entry) => entry.parentPath === parentPath) ??
    (await runtime.createProjectGroup({
      name: BOTS_GROUP_NAME,
      parentPath,
      createdFrom: 'manual'
    }))
  const created = await runtime.createFolderWorkspace({
    projectGroupId: group.id,
    name: bot.name,
    folderPath
  })
  return home(created.id)
}

/** Reads and writes inside one bot's home. Only Quirky writes these files; the bot has no file tool. */
export class BotHomeFiles {
  // one writer per home, so the journal, a memory verb and a tidy-up never interleave
  private chain: Promise<unknown> = Promise.resolve()

  constructor(readonly folderPath: string) {}

  private serialized<T>(body: () => Promise<T>): Promise<T> {
    const next = this.chain.then(body, body)
    this.chain = next.catch(() => undefined)
    return next
  }

  async readMemory(): Promise<string> {
    return (await readOptional(join(this.folderPath, 'MEMORY.md'))) ?? BOT_MEMORY_SEED
  }

  /**
   * Replaces MEMORY.md through `change`, which sees the file as it is now. Returns the before and
   * after text, or null when `change` left it alone.
   */
  changeMemory(
    change: (current: string) => string | null
  ): Promise<{ before: string; after: string } | null> {
    return this.serialized(async () => {
      const before = await this.readMemory()
      const after = change(before)
      if (after === null || after === before) {
        return null
      }
      await writeWhole(join(this.folderPath, 'MEMORY.md'), after)
      return { before, after }
    })
  }

  /** Writes the line Quirky owes for a closed item; a close already written adds nothing. */
  appendJournal(item: BotItem, closedAt: number): Promise<string> {
    const line = journalLine(item, closedAt)
    return this.serialized(async () => {
      const month = journalMonth(line)
      if (month === null) {
        return line
      }
      const path = join(this.folderPath, 'memory', 'journal', `${month}.md`)
      await mkdir(join(this.folderPath, 'memory', 'journal'), { recursive: true })
      const existing = await readOptional(path)
      const next = withJournalLine(existing, month, line)
      if (next !== existing) {
        await writeWhole(path, next)
      }
      return line
    })
  }

  /** The newest journal lines across the last few months, oldest first. */
  async recentJournal(limit: number): Promise<string[]> {
    const dir = join(this.folderPath, 'memory', 'journal')
    let names: string[]
    try {
      names = (await readdir(dir)).filter((name) => /^\d{4}-\d{2}\.md$/.test(name)).toSorted()
    } catch {
      return []
    }
    const months = await Promise.all(
      names.slice(-3).map(async (name) => (await readOptional(join(dir, name))) ?? '')
    )
    return recentJournalLines(months, limit)
  }

  /**
   * Applies a checked tidy-up in one serialized step: only if MEMORY.md is still what the run
   * read, file its topic and archive lines, then write MEMORY.md. Returns what changed, or null
   * when a newer edit got there first and nothing was written.
   */
  applyTidyUp(
    before: string,
    plan: { memory: string; topics: Record<string, string[]>; archive: string[] }
  ): Promise<{ before: string; after: string; filed: Record<string, string[]> } | null> {
    return this.serialized(async () => {
      if ((await this.readMemory()) !== before || plan.memory === before) {
        return null
      }
      const filed: Record<string, string[]> = { ...plan.topics }
      if (plan.archive.length > 0) {
        filed.archive = plan.archive
      }
      for (const [topic, lines] of Object.entries(filed)) {
        await this.writeFiled(topic, lines)
      }
      await writeWhole(join(this.folderPath, 'MEMORY.md'), plan.memory)
      return { before, after: plan.memory, filed }
    })
  }

  /** Takes lines a tidy-up filed back out of a topic or the archive, for Undo. */
  unfileLines(topic: string, lines: readonly string[]): Promise<void> {
    return this.serialized(async () => {
      const path = join(this.folderPath, 'memory', `${topic}.md`)
      const existing = await readOptional(path)
      if (existing === null) {
        return
      }
      const drop = new Set(lines.map((line) => line.trim()))
      const next = existing
        .split(/\r?\n/)
        .filter((line) => !drop.has(line.trim()))
        .join('\n')
      if (next !== existing) {
        await writeWhole(path, next)
      }
    })
  }

  private async writeFiled(topic: string, lines: readonly string[]): Promise<void> {
    const path = join(this.folderPath, 'memory', `${topic}.md`)
    const existing = await readOptional(path)
    const heading = topic === 'archive' ? 'Archive' : topic.replace(/-/g, ' ')
    const next = withFiledLines(existing, heading, lines)
    if (next !== existing) {
      await writeWhole(path, next)
    }
  }

  /** Files lines into a topic file or the archive, skipping lines it already holds. */
  fileLines(topic: string, lines: readonly string[]): Promise<void> {
    if (lines.length === 0) {
      return Promise.resolve()
    }
    return this.serialized(() => this.writeFiled(topic, lines))
  }
}
