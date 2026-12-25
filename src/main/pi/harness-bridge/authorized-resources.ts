// The optional catalog of read-only resources an agent may be shown. Nothing provides one yet: this
// is what one has to answer. A hit is metadata, so a hit that claims more than that is dropped.

import { z } from 'zod'
import { toolResult } from '../../../shared/plugins/plugin-tools'
import type { ToolSelectionTask } from '../../../shared/harness-bridge/tool-selection-contract'
import { answerFromToolResult } from './capability-answer'
import type { HarnessCapabilitySource, HarnessChat } from './chat-capabilities'

const HITS = 32

export type AuthorizedResourceCatalog = {
  /** Only what `chat`'s own workspace is authorized for; `query` is null for the start of the list. */
  search(
    request: {
      chat: HarnessChat
      task: ToolSelectionTask | null
      query: string | null
      limit: number
    },
    signal: AbortSignal
  ): Promise<unknown>
  /** Authorizes the read itself, whatever an earlier search answered. */
  read(
    request: { chat: HarnessChat; id: string; input: Record<string, unknown> },
    signal: AbortSignal
  ): Promise<unknown>
}

const pageSchema = z.object({ version: z.literal(1), resources: z.array(z.unknown()).max(HITS) })

/** Strict: a hit can't carry a method, a grant or a consent along. */
const resourceSchema = z.strictObject({
  id: z.string().min(1).max(256),
  name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  description: z.string().min(1).max(1024),
  access: z.literal('read'),
  inputSchema: z.looseObject({ type: z.literal('object') })
})

export function authorizedResourceSource(
  catalog: AuthorizedResourceCatalog
): HarnessCapabilitySource {
  return {
    findable: async () => true,
    list: async (chat, search, signal) => {
      const page = pageSchema.parse(await catalog.search({ chat, ...search, limit: HITS }, signal))
      const capabilities = page.resources.flatMap((entry) => {
        const resource = resourceSchema.safeParse(entry)
        return resource.success ? [{ ...resource.data, group: 'resource' }] : []
      })
      return { capabilities, complete: capabilities.length === page.resources.length }
    },
    read: async (chat, id, input, signal) =>
      answerFromToolResult(toolResult.parse(await catalog.read({ chat, id, input }, signal)))
  }
}
