import { mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { z } from 'zod'
import { writePluginFileAtomically } from './plugin-atomic-file-write'

const MAX_ROWS = 5000

/** One key per plugin operation, unambiguous whatever characters its parts hold. */
export function operationKey(pluginKey: string, projectKey: string, operationId: string): string {
  return JSON.stringify([pluginKey, projectKey, operationId])
}

export function operationIdOf(key: string): string {
  const parts: unknown = JSON.parse(key)
  const operationId: unknown = Array.isArray(parts) ? parts[2] : null
  if (typeof operationId !== 'string') {
    throw new Error('Not a plugin operation key.')
  }
  return operationId
}

export function isOperationOf(key: string, pluginKey: string, projectKey: string): boolean {
  return key.startsWith(`${JSON.stringify([pluginKey, projectKey]).slice(0, -1)},`)
}

/**
 * Durable rows keyed by plugin operation, so a retry after a restart finds what the first attempt
 * did. An unreadable file rejects every call: reading it as empty would run operations twice.
 */
export function operationFile<Row>(path: string, row: z.ZodType<Row>) {
  let loaded: Promise<Map<string, Row>> | null = null
  let writes: Promise<void> = Promise.resolve()

  const read = async (): Promise<Map<string, Row>> => {
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return new Map()
      }
      throw error
    }
    const stored: unknown = JSON.parse(text)
    if (typeof stored !== 'object' || stored === null) {
      throw new Error(`Unreadable plugin operation file: ${path}`)
    }
    return new Map(Object.entries(stored).map(([key, value]) => [key, row.parse(value)]))
  }

  const rows = (): Promise<Map<string, Row>> => {
    loaded ??= read().catch((error: unknown) => {
      loaded = null
      throw error
    })
    return loaded
  }

  const persist = (): Promise<void> => {
    const next = writes.then(async () => {
      const current = await rows()
      await mkdir(dirname(path), { recursive: true })
      await writePluginFileAtomically(path, JSON.stringify(Object.fromEntries(current)), {
        mode: 0o600
      })
    })
    writes = next.catch(() => {})
    return next
  }

  const write = async (current: Map<string, Row>, key: string, value: Row): Promise<void> => {
    current.set(key, value)
    for (const oldest of current.keys()) {
      if (current.size <= MAX_ROWS) {
        break
      }
      current.delete(oldest)
    }
    await persist()
  }

  return {
    async get(key: string): Promise<Row | undefined> {
      return (await rows()).get(key)
    },
    async entries(): Promise<[string, Row][]> {
      return [...(await rows())]
    },
    async set(key: string, value: Row): Promise<void> {
      await write(await rows(), key, value)
    },
    /** Answers the row that stands, which is the first one of several callers. */
    async setOnce(key: string, value: Row): Promise<Row> {
      const current = await rows()
      const standing = current.get(key)
      if (standing === undefined) {
        await write(current, key, value)
      }
      return standing ?? value
    },
    async delete(key: string): Promise<void> {
      if ((await rows()).delete(key)) {
        await persist()
      }
    }
  }
}
