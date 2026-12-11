import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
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

/** SOUL.md as Quirky writes it: a `# <name>` heading, then the instructions. */
export function soulText(bot: Pick<BotDefinition, 'name' | 'instructions'>): string {
  return `# ${bot.name}\n\n${bot.instructions.trim()}\n`
}

/** The instructions a SOUL.md file says, without its heading. A heading edit is never a change. */
export function parseSoul(file: string): { instructions: string } {
  const lines = file.replace(/\r\n/g, '\n').split('\n')
  if (/^# .*$/.test(lines[0] ?? '')) {
    lines.shift()
    if ((lines[0] ?? '').trim() === '') {
      lines.shift()
    }
  }
  return { instructions: lines.join('\n').trim() }
}

export function soulHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** The hash of the SOUL.md text Quirky last wrote, kept outside the home so an edit can't move it. */
export type BotSoulMarker = {
  get(botId: string): string | null
  set(botId: string, hash: string): void
}

export type BotSoulFile = { text: string; hash: string; mtimeMs: number }

export function botSoulPath(folderPath: string): string {
  return join(folderPath, 'SOUL.md')
}

export async function readSoul(folderPath: string): Promise<BotSoulFile | null> {
  const path = botSoulPath(folderPath)
  const text = await readOptional(path)
  if (text === null) {
    return null
  }
  const { mtimeMs } = await stat(path).catch(() => ({ mtimeMs: Date.now() }))
  return { text, hash: soulHash(text), mtimeMs }
}

/**
 * True when SOUL.md holds an edit that waits for you: Quirky wrote a version it knows, the file
 * changed since, and it says something other than the bot's instructions.
 */
export function soulIsPending(
  file: Pick<BotSoulFile, 'text' | 'hash'> | null,
  marker: string | null,
  bot: Pick<BotDefinition, 'instructions'>
): boolean {
  return (
    file !== null &&
    marker !== null &&
    file.hash !== marker &&
    parseSoul(file.text).instructions !== bot.instructions.trim()
  )
}

const soulLocks = new Map<string, Promise<unknown>>()

/** Runs `body` after every earlier SOUL.md write for this home, so checks and writes never interleave. */
export function withSoulLock<T>(folderPath: string, body: () => Promise<T>): Promise<T> {
  const previous = soulLocks.get(folderPath) ?? Promise.resolve()
  const next = previous.then(body, body)
  const settled = next.catch(() => undefined)
  soulLocks.set(folderPath, settled)
  void settled.then(() => {
    if (soulLocks.get(folderPath) === settled) {
      soulLocks.delete(folderPath)
    }
  })
  return next
}

/** Writes SOUL.md through the same atomic path Quirky uses for every home file. */
export function writeSoul(folderPath: string, text: string): Promise<void> {
  return writeWhole(botSoulPath(folderPath), text)
}

/**
 * Brings SOUL.md to the bot's instructions and records what Quirky wrote, unless the file holds an
 * edit that waits for you. A file that already says what the bot says is reclaimed, so an applied
 * edit lands canonically and a stale marker is repaired. Without a marker port every start rewrites.
 */
async function syncSoul(
  folderPath: string,
  bot: BotDefinition,
  marker: BotSoulMarker | undefined
): Promise<void> {
  const soul = soulText(bot)
  if (marker === undefined) {
    if ((await readOptional(botSoulPath(folderPath))) !== soul) {
      await writeSoul(folderPath, soul)
    }
    return
  }
  await withSoulLock(folderPath, async () => {
    const file = await readSoul(folderPath)
    if (soulIsPending(file, marker.get(bot.id), bot)) {
      return
    }
    if (file?.text !== soul) {
      await writeSoul(folderPath, soul)
    }
    marker.set(bot.id, soulHash(soul))
  })
}

/**
 * Finds or creates the bot's home folder, its files and its folder workspace under the hidden
 * Bots group. SOUL.md follows the confirmed definition except while it holds an edit you haven't
 * applied; MEMORY.md is seeded once and never overwritten here. Safe to call on every start.
 */
export async function ensureBotHome(
  runtime: AvatarHomeRuntime,
  profileDirectory: string,
  bot: BotDefinition,
  soulMarker?: BotSoulMarker
): Promise<BotHome> {
  const parentPath = botHomesParent(profileDirectory)
  const folderPath = botHomePath(profileDirectory, bot.id)
  await mkdir(join(folderPath, 'memory', 'journal'), { recursive: true })
  await syncSoul(folderPath, bot, soulMarker)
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
