import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { durableWriteTempPath, writeFileDurable } from '../durable-file-write'

/** The account home a chat pins: the folder every session's own folder is in. */
export const PI_DURABLE_HOME_VARIABLE = 'QUIRKY_PI_DURABLE_HOME'

export const piDurableHome = (stateDirectory: string): string =>
  join(stateDirectory, 'pi-durable-sessions')

export type PiDurableSessionStorage = {
  directory: string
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
  return { directory, database }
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

/** Saved before it is sent. A worker that dies first leaves it for the next one, which applies it
 *  before it resumes any work and then removes it. */
export async function savePiDurableStop(
  { directory }: PiDurableSessionStorage,
  stopId: string
): Promise<void> {
  const file = join(directory, 'stop-requested.json')
  await writeFileDurable(durableWriteTempPath(file), file, JSON.stringify({ stopId }))
}
