import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { readdir, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { durableWriteTempPath, writeFileDurable } from '../durable-file-write'

/** The account home a chat pins: the folder every session's own folder is in. */
export const PI_DURABLE_HOME_VARIABLE = 'QUIRKY_PI_DURABLE_HOME'

export const piDurableHome = (stateDirectory: string): string =>
  join(stateDirectory, 'pi-durable-sessions')

export type PiDurableSessionStorage = {
  directory: string
  /** The conversation's own id, which its folder is named by. */
  conversation: string
  /** Names the conversation: the worker keeps everything about it in this one file. */
  database: string
}

/**
 * Keyed by the session alone, so a git worktree, a plain folder and an SSH host all work alike.
 * A session starts another conversation when the host rewinds or clears it, and that one must not
 * open on the memory of the last, so each conversation has a folder of its own.
 */
export function piDurableSessionStorage(
  home: string,
  sessionId: string,
  saved: string | null
): PiDurableSessionStorage {
  if (sessionId !== basename(sessionId) || ['', '.', '..'].includes(sessionId)) {
    throw new Error('A Pi Durable session needs an id that can name a folder')
  }
  const conversation = saved === null ? randomUUID() : basename(dirname(saved))
  const directory = join(home, sessionId, conversation)
  const database = join(directory, 'session.sqlite')
  if (saved !== null && saved !== database) {
    throw new Error('The saved conversation belongs to another Pi Durable session')
  }
  return { directory, conversation, database }
}

export const isPiDurableSessionSaved = ({ database }: PiDurableSessionStorage): boolean =>
  existsSync(database)

export function createPiDurableSessionFolder({ directory }: PiDurableSessionStorage): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
}

/** For a conversation that never opened, so nothing was ever sent to it. */
export function discardPiDurableSessionFolder({ directory }: PiDurableSessionStorage): void {
  rmSync(directory, { recursive: true, force: true })
}

/** Everything the chat's conversations saved, for a chat that is deleted for good. */
export async function deletePiDurableChatFolder(home: string, sessionId: string): Promise<void> {
  const directory = dirname(piDurableSessionStorage(home, sessionId, null).directory)
  await rm(directory, { recursive: true, force: true })
}

/**
 * Deletes what chats left that no longer have a record. `listHeld` is asked after the folders are
 * read, because a chat gets its record before its folder; null when it cannot be trusted.
 */
export async function sweepPiDurableChatFolders(
  home: string,
  listHeld: () => readonly string[] | null
): Promise<void> {
  if (!existsSync(home)) {
    return
  }
  const folders = await readdir(home, { withFileTypes: true })
  const held = listHeld()
  if (!held) {
    return
  }
  const chats = new Set(held)
  for (const folder of folders) {
    if (folder.isDirectory() && !chats.has(folder.name)) {
      await deletePiDurableChatFolder(home, folder.name)
    }
  }
}

const STOP_FILE = 'stop-requested.json'

/** Whether somebody's Stop still waits for a worker to apply it. */
export const isPiDurableStopSaved = ({ directory }: Pick<PiDurableSessionStorage, 'directory'>) =>
  existsSync(join(directory, STOP_FILE))

/** Saved before it is sent. A worker that dies first leaves it for the next one, which applies it
 *  before it resumes any work and then removes it. */
export async function savePiDurableStop(
  { directory }: PiDurableSessionStorage,
  stopId: string
): Promise<void> {
  const file = join(directory, STOP_FILE)
  await writeFileDurable(durableWriteTempPath(file), file, JSON.stringify({ stopId }))
}
