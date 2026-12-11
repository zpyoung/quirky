import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { durableWriteTempPath, writeFileDurable } from '../durable-file-write'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../ipc/filesystem/local-regular-file-read'
import { listRegisteredPtys } from '../memory/pty-registry'
import { mcpHostListFolder } from './mcp-host-list-file'

const MAX_RECEIPTS = 400
const MAX_FILE_BYTES = 2 * 1024 * 1024
const terminalDeliverySchema = z.object({
  agent: z.enum(['claude', 'codex']),
  workspaceId: z.string().max(4096).nullable(),
  configPath: z.string().max(4096),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/)
})
const receiptSchema = terminalDeliverySchema.extend({
  ptyId: z.string().max(4096),
  incarnationId: z.string().max(512)
})
const fileSchema = z.object({
  version: z.literal(1),
  receipts: z.array(receiptSchema).max(MAX_RECEIPTS)
})
export type McpTerminalDelivery = z.infer<typeof terminalDeliverySchema>
type Receipt = z.infer<typeof receiptSchema>

let state: Promise<Map<string, Receipt>> | null = null
let writes = Promise.resolve()
let queued = false

function pathOnHost(): string {
  return join(mcpHostListFolder(), 'terminal-delivery.json')
}

function receipts(): Promise<Map<string, Receipt>> {
  state ??= (async () => {
    const { handle, stats } = await openLocalRegularFile(pathOnHost())
    try {
      const stored = await readLocalFileBounded(handle, MAX_FILE_BYTES, stats.size)
      const parsed = fileSchema.safeParse(JSON.parse(stored.toString('utf8')))
      return new Map(
        (parsed.success ? parsed.data.receipts : []).map((entry) => [entry.ptyId, entry])
      )
    } finally {
      await handle.close()
    }
  })().catch(() => new Map<string, Receipt>())
  return state
}

function trim(entries: Map<string, Receipt>, newest: string): void {
  if (entries.size <= MAX_RECEIPTS) {
    return
  }
  const online = new Set(listRegisteredPtys().map(({ ptyId }) => ptyId))
  for (const id of entries.keys()) {
    if (entries.size <= MAX_RECEIPTS) {
      return
    }
    if (id !== newest && !online.has(id)) {
      entries.delete(id)
    }
  }
  for (const id of entries.keys()) {
    if (entries.size <= MAX_RECEIPTS) {
      return
    }
    entries.delete(id)
  }
}

export async function readMcpTerminalDelivery(
  ptyId: string,
  incarnationId: string | null
): Promise<McpTerminalDelivery | null> {
  const row = incarnationId ? (await receipts()).get(ptyId) : undefined
  return row && row.incarnationId === incarnationId ? row : null
}

export function recordMcpTerminalDelivery(
  ptyId: string,
  incarnationId: string | undefined,
  delivery: McpTerminalDelivery | undefined
): void {
  if (!delivery || !incarnationId) {
    return
  }
  const checked = receiptSchema.safeParse({ ...delivery, ptyId, incarnationId })
  if (!checked.success) {
    return
  }
  void receipts().then((entries) => {
    entries.delete(ptyId)
    entries.set(ptyId, checked.data)
    trim(entries, ptyId)
    if (queued) {
      return
    }
    queued = true
    writes = writes
      .then(async () => {
        queued = false
        const path = pathOnHost()
        await mkdir(dirname(path), { recursive: true, mode: 0o700 })
        await writeFileDurable(
          durableWriteTempPath(path),
          path,
          JSON.stringify({ version: 1, receipts: [...entries.values()] }),
          0o600
        )
      })
      .catch(() => undefined)
  })
}
