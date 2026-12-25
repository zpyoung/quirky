import { posix } from 'node:path'
import { z } from 'zod'
import { digestOf, digestSchema } from '../content-digest'
import { handoffTransport } from '../extraction/module-facts'
import { surfaceOf } from '../flow/consumer-surface'
import type { FlowStart } from '../flow/flow-contract'
import type { ContractTable, StoredCapability } from '../store/contract-table'
import { explorerCommand, projectKey, withGeneration } from './explorer-scope'

const PAGE_ITEMS = 50
/** Rows one command looks at. A rare filter answers with a cursor instead of reading everything. */
const SCAN_ROWS = 2000
const SCAN_STEP = 200
const MAX_SENDERS = 200
const GROUP_FOLDERS = 3

const surface = z.string().min(1).max(200)

/** What the search box and the filters say, in the terms this index can answer. */
export const capabilityQuery = z.strictObject({
  text: z.string().trim().max(200).default(''),
  transport: handoffTransport.nullable().default(null),
  /** Where the code that uses it runs. */
  affected: surface.nullable().default(null),
  /** Where the code that answers it runs. */
  entry: surface.nullable().default(null)
})

const position = z.tuple([z.string().max(1024), z.int().nonnegative()])

export type Capability = {
  id: string
  group: { kind: 'plugin' | 'subsystem'; name: string }
  transport: StoredCapability['transport']
  name: string
  /** False when the code names a constant or a template and never the text itself. */
  literal: boolean
  provider: string | null
  version: number | null
  start: FlowStart
  /** The first place that answers it, and how many there are. */
  path: string
  symbol: string | null
  line: number
  answers: number
  entry: string
  usedFrom: string[]
}

/** Tells which plugin a file belongs to: the one with the nearest manifest above it. */
function pluginFolders(
  manifests: ReturnType<ContractTable['manifests']>
): (path: string) => string | null {
  const folders = manifests
    .map(({ path, key }) => ({ folder: posix.dirname(path), key }))
    .sort((a, b) => b.folder.length - a.folder.length)
  return (path) =>
    folders.find(({ folder }) => folder === '.' || path.startsWith(`${folder}/`))?.key ?? null
}

function subsystemOf(path: string): string {
  return path.split('/').slice(0, -1).slice(0, GROUP_FOLDERS).join('/') || '.'
}

function capabilityOf(
  row: StoredCapability,
  partition: number,
  contracts: ContractTable,
  pluginOf: (path: string) => string | null
): Capability {
  const { transport, name, literal, provider, version, digest, module, line, answers } = row
  const path = row.path ?? module
  const plugin = provider ?? pluginOf(module)
  const senders = digest === null ? [] : contracts.senders(partition, row, MAX_SENDERS)
  const usedFrom = senders.flatMap((sender) => {
    const from = pluginOf(sender.path)
    // Without a name, a request stays inside the plugin that sends it.
    return provider !== null && sender.provider === null && from !== provider
      ? []
      : surfaceOf(sender.path, from)
  })
  return {
    id: digestOf([transport, digest ?? name, provider, version]),
    group:
      plugin === null
        ? { kind: 'subsystem', name: subsystemOf(module) }
        : { kind: 'plugin', name: plugin },
    transport,
    name,
    literal,
    provider,
    version,
    start: {
      transport,
      // A constant's digest also finds the other places that spell the same text another way.
      name: literal || digest === null ? name : `=${digest}`,
      ...(provider === null ? {} : { provider }),
      ...(version === null ? {} : { version })
    },
    path,
    symbol: row.symbol,
    line,
    answers,
    entry: surfaceOf(path, pluginOf(path)),
    usedFrom: [...new Set(usedFrom)].sort()
  }
}

export const listCapabilities = explorerCommand(
  z.strictObject({
    projectKey,
    generationId: digestSchema,
    query: capabilityQuery,
    cursor: position.nullable().default(null)
  }),
  withGeneration(({ input, index }, { partition, record }) => {
    const { contracts } = index.store
    const { text, transport, affected, entry } = input.query
    const words = [...new Set(text.split(/\s+/).filter(Boolean))].slice(0, 8)
    const manifests = contracts.manifests(partition)
    const pluginOf = pluginFolders(manifests)
    const items: Capability[] = []
    let after = input.cursor && { module: input.cursor[0], at: input.cursor[1] }
    let more = true
    for (let scanned = 0; more && items.length < PAGE_ITEMS && scanned < SCAN_ROWS;) {
      const rows = contracts.capabilities(partition, { words, transport }, after, SCAN_STEP)
      more = rows.length === SCAN_STEP
      scanned += rows.length
      for (const row of rows) {
        if (items.length === PAGE_ITEMS) {
          more = true
          break
        }
        const capability = capabilityOf(row, partition, contracts, pluginOf)
        after = { module: row.module, at: row.at }
        if (
          (entry === null || capability.entry === entry) &&
          (affected === null || capability.usedFrom.includes(affected))
        ) {
          items.push(capability)
        }
      }
    }
    return {
      status: 'ok',
      items,
      /** Every plugin of the index, whose surface a query can name. */
      plugins: [...new Set(manifests.map(({ key }) => key))].sort(),
      cursor: more && after ? [after.module, after.at] : null,
      complete: record.coverage.complete
    }
  })
)
