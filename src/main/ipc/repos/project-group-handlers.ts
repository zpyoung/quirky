import { ipcMain } from 'electron'
import type { NestedRepoScanResult } from '../../../shared/project-group-types'
import {
  ProjectGroupCancelNestedScanArgs,
  ProjectGroupScanNestedArgs,
  parseProjectGroupIpcArgs
} from './repo-ipc-arg-schemas'
import { activeNestedRepoScans, runNestedRepoScanForIpc } from './nested-repo-scan-ipc'

/** Scan and cancel stay on IPC: they stream progress to the window. */
export function registerProjectGroupHandlers(): void {
  ipcMain.handle(
    'projectGroups:scanNested',
    async (event, rawArgs: unknown): Promise<NestedRepoScanResult> => {
      const args = parseProjectGroupIpcArgs(
        ProjectGroupScanNestedArgs,
        rawArgs,
        'invalid_project_group_scan_nested_args'
      )
      return runNestedRepoScanForIpc(event, args)
    }
  )

  ipcMain.handle('projectGroups:cancelNestedScan', (_event, rawArgs: unknown): boolean => {
    const args = parseProjectGroupIpcArgs(
      ProjectGroupCancelNestedScanArgs,
      rawArgs,
      'invalid_project_group_cancel_nested_scan_args'
    )
    const controller = activeNestedRepoScans.get(args.scanId)
    if (!controller) {
      return false
    }
    controller.abort()
    return true
  })
}
