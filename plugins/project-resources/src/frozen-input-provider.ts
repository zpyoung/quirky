import { frozenInputLabel } from '@quirky/plugin-sdk/handoff'
import type { ProjectCatalog } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { completenessOf, digest, type FrozenInput } from './frozen-input'
import { providedCommand } from './provided-command'
import { pageInput, type Command } from './scoped-command'
import { placeNameOf, withdrawalsOf } from './start-checks'
import type { UsableInput } from './store/frozen-input-store'
import { inTransaction } from './store/resources-db'

/** An answer can hold 64 KB. This many of the longest rows still fit. */
const MAX_LISTED = 25

const reference = z.string().min(1).max(4096)
const openInput = z.strictObject({
  id: reference,
  revision: reference,
  digest,
  use: z.strictObject({
    kind: z.enum(['loop', 'pipeline-run']),
    placeId: z.string().min(1).max(256),
    /** Loop names have no limit, so a long one is cut and never refused. */
    name: z.string()
  })
})
const listInput = z.strictObject({
  limit: z.int().min(1).max(MAX_LISTED).default(MAX_LISTED),
  cursor: pageInput.cursor
})

const answerFor = (found: UsableInput) =>
  found.status === 'ok'
    ? {
        status: found.status,
        revision: found.input.revision,
        digest: found.input.digest,
        salt: found.salt,
        label: found.input.label,
        completeness: completenessOf(found.input.source),
        text: found.text
      }
    : { status: found.status }

/** Where it came from, for a person who chooses one. It holds no absolute path, ID or plain digest. */
function originOf({ source }: FrozenInput, catalog: ProjectCatalog, projectKey: string) {
  const { kind, workspace, lines, uncommitted, record } = source
  return {
    kind,
    /** The name of the checkout or folder while the project still has it. */
    workspace: frozenInputLabel(placeNameOf(catalog, projectKey, workspace)),
    lines,
    uncommitted,
    recordType: record?.type ?? null
  }
}

/** What Loops and Pipelines ask right before each send, and what their settings offer. */
export const frozenInputProvider: Readonly<Record<string, Command>> = {
  'provide.inputs.open': providedCommand(
    { name: 'inputs.open', version: 1, schema: openInput, forHost: true },
    ({ inputs, input, catalog, projectKey, consumer }, db) => {
      const { use, ...ref } = input
      const withdrawals = withdrawalsOf(catalog, projectKey)
      const usedBy = { ...use, consumer, name: frozenInputLabel(use.name) ?? use.placeId }
      const { found, isDue } = inTransaction(
        db,
        () => {
          const copy = inputs.usable(ref, withdrawals)
          const isNoted = copy.status !== 'ok' || inputs.isUseRecorded(copy.input, usedBy)
          return { found: copy, isDue: !isNoted }
        },
        'DEFERRED'
      )
      if (!isDue) {
        return answerFor(found)
      }
      return inTransaction(db, () => {
        // Read again under the write lock, because it can be deleted or withdrawn in between.
        const copy = inputs.usable(ref, withdrawals)
        if (copy.status === 'ok') {
          inputs.recordUse(copy.input, usedBy)
        }
        return answerFor(copy)
      })
    }
  ),
  'provide.inputs.list': providedCommand(
    { name: 'inputs.list', version: 1, schema: listInput, forHost: true },
    ({ inputs, input, catalog, projectKey }, db) => {
      const { items, total, nextCursor } = inTransaction(
        db,
        () => inputs.list({ ...input, onlyUsable: true }, withdrawalsOf(catalog, projectKey)),
        'DEFERRED'
      )
      return {
        items: items.map((copy) => ({
          id: copy.id,
          revision: copy.revision,
          digest: copy.digest,
          label: copy.label,
          origin: originOf(copy, catalog, projectKey),
          characters: copy.characters,
          capturedAt: copy.capturedAt,
          expiresAt: copy.expiresAt
        })),
        total,
        nextCursor
      }
    }
  )
}
