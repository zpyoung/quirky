import type { IpcMainInvokeEvent } from 'electron'
import { isAbsolute } from 'node:path'
import type { z } from 'zod'
import type { NestedRepoScanResult } from '../../../shared/project-group-types'
import { scanNestedRepos } from '../../project-groups/nested-repo-discovery'
import { rememberCompletedNestedRepoScan } from '../../project-groups/completed-nested-repo-scans'
import type { ProjectGroupScanNestedArgs } from './repo-ipc-arg-schemas'

export const activeNestedRepoScans = new Map<string, AbortController>()
function validateNestedRepoScanRoot(path: string, connectionId?: string): void {
  if (connectionId) {
    return
  }
  if (!isAbsolute(path)) {
    throw new Error('Repo path must be an absolute path')
  }
}

async function scanNestedReposForIpc(args: {
  path: string
  connectionId?: string
  options?: unknown
  signal?: AbortSignal
  onProgress?: (scan: NestedRepoScanResult) => void
}): Promise<NestedRepoScanResult> {
  validateNestedRepoScanRoot(args.path, args.connectionId)
  if (!args.connectionId) {
    return scanNestedRepos({
      path: args.path,
      options: args.options,
      signal: args.signal,
      onProgress: args.onProgress
    })
  }
  // Why: this process serves no SSH target, so a remote scan has nothing to read.
  throw new Error('ssh_connection_unavailable')
}

export async function runNestedRepoScanForIpc(
  event: IpcMainInvokeEvent,
  args: z.infer<typeof ProjectGroupScanNestedArgs>
): Promise<NestedRepoScanResult> {
  const controller = args.scanId ? new AbortController() : undefined
  if (args.scanId && controller) {
    activeNestedRepoScans.get(args.scanId)?.abort()
    activeNestedRepoScans.set(args.scanId, controller)
  }

  try {
    const scan = await scanNestedReposForIpc({
      ...args,
      signal: controller?.signal,
      onProgress: args.scanId
        ? (scan) => {
            event.sender.send('projectGroups:scanNestedProgress', {
              scanId: args.scanId,
              scan
            })
          }
        : undefined
    })
    if (args.scanId) {
      rememberCompletedNestedRepoScan(args.scanId, scan)
    }
    return scan
  } finally {
    if (args.scanId && activeNestedRepoScans.get(args.scanId) === controller) {
      activeNestedRepoScans.delete(args.scanId)
    }
  }
}
