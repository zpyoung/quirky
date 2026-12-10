import { z } from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'

const project = z.object({
  id: z.string(),
  displayName: z.string(),
  path: z.string(),
  kind: z.enum(['git', 'folder']).optional()
})
const projectAdded = z.object({ repo: project })

export const mobileProjectAdd = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'repo.mobile-add-project',
    method: 'repo.add',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('mobile-project-added', projectAdded)
  })
)
export const mobileProjectCreate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'repo.mobile-create-project',
    method: 'repo.create',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('mobile-project-created', projectAdded)
  })
)
export const mobileProjectClone = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'repo.mobile-clone-project',
    method: 'repo.cloneCancellable',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'mobile-project-clone-result',
      z.union([projectAdded, z.object({ cancelled: z.literal(true) })])
    )
  })
)
export const mobileProjectCloneCancel = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'repo.mobile-cancel-project-clone',
    method: 'repo.cloneCancel',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('mobile-project-clone-cancelled', z.object({ cancelled: z.boolean() }))
  })
)
export const mobileProjectCreateParent = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'repo.mobile-default-project-folder',
    method: 'repo.defaultCreateParent',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('mobile-project-parent', z.object({ parentPath: z.string() }))
  })
)
export const mobileProjectDirectories = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.mobile-project-folders',
    method: 'files.browseServerDir',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'mobile-project-host-directories',
      z.object({
        resolvedPath: z.string(),
        entries: z.array(
          z.object({
            name: z.string(),
            isDirectory: z.boolean(),
            isSymlink: z.boolean().optional()
          })
        )
      })
    )
  })
)

export type MobileAdmittedProject = z.infer<typeof project>
