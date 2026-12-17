import { z } from 'zod'
import { localModuleServiceDescriptor } from '../../../shared/local-modules/services'
import { sharedWorkerRouter } from '../worker-router'
import type { ServiceDefinition } from '../service-router'

const MAX_ROWS = 100_000

const FolderWorkspaceOrderInputSchema = z.object({
  rootId: z.string(),
  rows: z
    .array(
      z.object({
        id: z.string(),
        createdAt: z.number().optional(),
        lastActivityAt: z.number()
      })
    )
    .max(MAX_ROWS)
})

const FolderWorkspaceOrderResultSchema = z
  .object({ order: z.array(z.int().nonnegative()).max(MAX_ROWS) })
  .refine(({ order }) => new Set(order).size === order.length)

export type FolderWorkspaceOrderInput = z.infer<typeof FolderWorkspaceOrderInputSchema>
export type FolderWorkspaceOrderResult = z.infer<typeof FolderWorkspaceOrderResultSchema>

/**
 * Orders folder workspace rows: the root first, then newest by creation (or last activity).
 * Returns indexes into `rows` so duplicate ids cannot be confused.
 */
export function orderFolderWorkspacesInstalled({
  rootId,
  rows
}: FolderWorkspaceOrderInput): FolderWorkspaceOrderResult {
  const order = rows.map((_, index) => index)
  order.sort((left, right) => {
    const a = rows[left]
    const b = rows[right]
    if (a.id === rootId) {
      return -1
    }
    if (b.id === rootId) {
      return 1
    }
    return (b.createdAt ?? b.lastActivityAt) - (a.createdAt ?? a.lastActivityAt)
  })
  return { order }
}

export const folderWorkspaceOrderService: ServiceDefinition<
  FolderWorkspaceOrderInput,
  FolderWorkspaceOrderResult
> = {
  descriptor: localModuleServiceDescriptor('worktrees.folder-order.v1'),
  input: FolderWorkspaceOrderInputSchema,
  output: FolderWorkspaceOrderResultSchema,
  outputLabel: 'folder workspace order',
  installed: orderFolderWorkspacesInstalled
}

/** Orders on the active worker, or the installed ordering when none is staged. */
export function routeFolderWorkspaceOrder(
  input: FolderWorkspaceOrderInput
): FolderWorkspaceOrderResult | Promise<FolderWorkspaceOrderResult> {
  return sharedWorkerRouter().route(folderWorkspaceOrderService, input)
}

/** Orders on the active worker and falls back once to the installed ordering if it fails. */
export async function orderFolderWorkspacesRouted(
  input: FolderWorkspaceOrderInput
): Promise<FolderWorkspaceOrderResult> {
  try {
    return await routeFolderWorkspaceOrder(input)
  } catch {
    return orderFolderWorkspacesInstalled(input)
  }
}
