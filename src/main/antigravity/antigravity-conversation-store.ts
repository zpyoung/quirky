import type { BigIntStats } from 'node:fs'
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm
} from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { nativeChatScratchFolderName } from '../native-chat/native-chat-scratch-folder'

export const ANTIGRAVITY_APP_DATA = 'antigravity-acp'
export const ANTIGRAVITY_CHAT_HOME = 'antigravity-chat'
export const ANTIGRAVITY_STORE_FOLDERS = ['conversations', 'brain'] as const
const SUFFIXES = ['.db-wal', '.db-shm', '.db-journal', '.meta', '.db']
const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/
const swarmMembers = z.object({
  members: z.record(
    z.string(),
    z.object({ conversation_id: z.string().optional(), role: z.string().optional() })
  )
})

export function antigravityLegacyStore(dataDirectory: string): string {
  return join(dataDirectory, ANTIGRAVITY_CHAT_HOME, ANTIGRAVITY_APP_DATA)
}

export function antigravityNativeStore(home: string): string {
  return join(home, '.gemini', 'antigravity-cli')
}

export function antigravityConversationSlot(dataDirectory: string, sessionId: string): string {
  return join(dataDirectory, 'agy-sessions', nativeChatScratchFolderName(sessionId))
}

function assertAntigravityConversationId(id: string): void {
  if (!CONVERSATION_ID.test(id)) {
    throw new Error('Antigravity returned an invalid conversation ID.')
  }
}

export function antigravityMissing(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT'
}

function statEntry(path: string) {
  return lstat(path, { bigint: true }).catch((error: unknown) => {
    if (!antigravityMissing(error)) {
      throw error
    }
    return null
  })
}

export async function ensureAntigravityPrivateDirectory(path: string): Promise<void> {
  await mkdir(path, { mode: 0o700, recursive: true })
  const entry = await statEntry(path)
  if (!entry?.isDirectory() || (entry.mode & 0o077n) !== 0n) {
    throw new Error('Antigravity session storage is not private.')
  }
}

export async function antigravityConversationExists(store: string, id: string): Promise<boolean> {
  assertAntigravityConversationId(id)
  return (await statEntry(join(store, 'conversations', `${id}.db`)))?.isFile() === true
}

function fingerprint(entry: BigIntStats): string {
  return `${entry.dev}:${entry.ino}:${entry.size}:${entry.mtimeNs}:${entry.ctimeNs}`
}

async function fileSnapshot(store: string, id: string): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  for (const suffix of SUFFIXES) {
    const name = `conversations/${id}${suffix}`
    const entry = await statEntry(join(store, name))
    if (entry?.isFile()) {
      files.set(name, fingerprint(entry))
    }
  }
  return files
}

async function brainSnapshot(root: string): Promise<string | null> {
  if (!(await statEntry(root))?.isDirectory()) {
    return null
  }
  const walk = async (folder: string) => {
    const entries = await readdir(join(root, folder), { withFileTypes: true })
    for (const { name } of entries) {
      const path = join(folder, name)
      const entry = await statEntry(join(root, path))
      if (entry?.isDirectory()) {
        rows.push(`d:${path}:${fingerprint(entry)}`)
        await walk(path)
      } else if (entry?.isFile()) {
        rows.push(`f:${path}:${fingerprint(entry)}`)
      }
    }
  }
  const rows: string[] = []
  await walk('')
  return JSON.stringify(rows.sort())
}

async function brainIds(store: string, id: string): Promise<string[]> {
  const generated = join(store, 'brain', id, '.system_generated')
  const entries = await readdir(join(generated, 'subagents'), { withFileTypes: true }).catch(
    (error: unknown) => {
      if (!antigravityMissing(error)) {
        throw error
      }
      return []
    }
  )
  const ids = new Set([id])
  for (const entry of entries) {
    const child = /^([A-Za-z0-9][A-Za-z0-9-]{0,127})\.json$/.exec(entry.name)?.[1]
    if (entry.isFile() && child) {
      ids.add(child)
    }
  }
  const membersPath = join(generated, 'swarm', 'members.json')
  const stats = await statEntry(membersPath)
  if (stats?.isFile() && stats.size <= 256n * 1024n) {
    const text = await readFile(membersPath, 'utf8')
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch {
      // agy may be rewriting the file; the source fingerprint still guards the copy.
    }
    const parsed = swarmMembers.safeParse(value)
    if (parsed.success) {
      for (const [name, member] of Object.entries(parsed.data.members)) {
        const child = member.conversation_id
        if (
          name !== 'coordinator' &&
          member.role !== 'coordinator' &&
          child &&
          CONVERSATION_ID.test(child)
        ) {
          ids.add(child)
        }
      }
    }
  }
  return [...ids]
}

/** Copies a stable provider snapshot, publishing its database last. Never moves the source. */
export async function copyAntigravityConversation(
  source: string,
  target: string,
  id: string,
  assertCurrent: () => void
): Promise<boolean> {
  if (!(await antigravityConversationExists(source, id))) {
    return false
  }
  for (const folder of ANTIGRAVITY_STORE_FOLDERS) {
    await mkdir(join(target, folder), { recursive: true, mode: 0o700 })
  }
  const snapshot = await fileSnapshot(source, id)
  const db = `conversations/${id}.db`
  if (!snapshot.has(db)) {
    return false
  }
  const stage = await mkdtemp(join(target, '.copy-'))
  const changed = () =>
    new Error('The Antigravity conversation changed while being copied. Try again.')
  try {
    await mkdir(join(stage, 'conversations'), { mode: 0o700 })
    for (const path of snapshot.keys()) {
      assertCurrent()
      await copyFile(join(source, path), join(stage, path))
    }
    const brains = new Map<string, string | null>()
    for (const child of await brainIds(source, id)) {
      assertCurrent()
      const path = join(source, 'brain', child)
      const before = await brainSnapshot(path)
      brains.set(child, before)
      if (before !== null) {
        await cp(path, join(stage, 'brain', child), {
          recursive: true,
          filter: async (entry) => {
            assertCurrent()
            const stat = await statEntry(entry)
            return stat?.isFile() === true || stat?.isDirectory() === true
          }
        })
      }
    }
    for (const [child, before] of brains) {
      if ((await brainSnapshot(join(source, 'brain', child))) !== before) {
        throw changed()
      }
    }
    const after = await fileSnapshot(source, id)
    if (
      after.size !== snapshot.size ||
      [...snapshot].some(([path, value]) => after.get(path) !== value)
    ) {
      throw changed()
    }
    assertCurrent()
    if (await antigravityConversationExists(target, id)) {
      throw new Error('The Antigravity conversation already exists in the destination.')
    }
    for (const suffix of SUFFIXES) {
      const path = `conversations/${id}${suffix}`
      if (!snapshot.has(path)) {
        await rm(join(target, path), { force: true })
      }
    }
    for (const [child, before] of brains) {
      if (before !== null) {
        const path = join(target, 'brain', child)
        if (await statEntry(path)) {
          continue
        }
        await rename(join(stage, 'brain', child), path)
      }
    }
    for (const path of snapshot.keys()) {
      await rename(join(stage, path), join(target, path))
    }
    return true
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

export async function deleteAntigravityConversation(store: string, id: string): Promise<boolean> {
  assertAntigravityConversationId(id)
  await Promise.all([
    ...SUFFIXES.map((suffix) =>
      rm(join(store, 'conversations', `${id}${suffix}`), { force: true })
    ),
    rm(join(store, 'brain', id), { recursive: true, force: true })
  ])
  return true
}
