import { z } from 'zod'
import { rpcResultOrThrow } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'

const project = z.object({
  id: z.string(),
  displayName: z.string(),
  path: z.string(),
  kind: z.enum(['git', 'folder']).optional()
})
const projectAdded = z.object({ repo: project })

export const mobileProjectAdd = rpcResultOrThrow({
  name: 'repo.mobile-add-project',
  method: 'repo.add',
  read: rpcResultVariant('mobile-project-added', projectAdded)
})
export const mobileProjectCreate = rpcResultOrThrow({
  name: 'repo.mobile-create-project',
  method: 'repo.create',
  read: rpcResultVariant('mobile-project-created', projectAdded)
})
export const mobileProjectClone = rpcResultOrThrow({
  name: 'repo.mobile-clone-project',
  method: 'repo.cloneCancellable',
  read: rpcResultVariant(
    'mobile-project-clone-result',
    z.union([projectAdded, z.object({ cancelled: z.literal(true) })])
  )
})
export const mobileProjectCloneCancel = rpcResultOrThrow({
  name: 'repo.mobile-cancel-project-clone',
  method: 'repo.cloneCancel',
  read: rpcResultVariant('mobile-project-clone-cancelled', z.object({ cancelled: z.boolean() }))
})
export const mobileProjectCreateParent = rpcResultOrThrow({
  name: 'repo.mobile-default-project-folder',
  method: 'repo.defaultCreateParent',
  read: rpcResultVariant('mobile-project-parent', z.object({ parentPath: z.string() }))
})
export const mobileProjectDirectories = rpcResultOrThrow({
  name: 'files.mobile-project-folders',
  method: 'files.browseServerDir',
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

export type MobileAdmittedProject = z.infer<typeof project>
