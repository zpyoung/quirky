import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type {
  ComputerUsePermissionId,
  ComputerUsePermissionResetResult,
  ComputerUsePermissionSetupResult,
  ComputerUsePermissionStatusResult
} from '../../shared/computer-use-permissions-types'
import { computerUsePermissionStatusGate } from '../computer/macos-computer-use-permission-status-gate'
import { isTrustedUIRenderer } from './ui'

function requireTrustedRenderer(event: IpcMainInvokeEvent): void {
  if (!isTrustedUIRenderer(event.sender) || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('Computer use permissions can only be managed by the desktop window.')
  }
}

export function registerComputerUsePermissionHandlers(): void {
  ipcMain.handle(
    'computerUsePermissions:openSetup',
    async (
      event,
      args?: { id?: ComputerUsePermissionId }
    ): Promise<ComputerUsePermissionSetupResult> => {
      requireTrustedRenderer(event)
      const { openComputerUsePermissions } =
        await import('../computer/macos-computer-use-permissions')
      return openComputerUsePermissions(args?.id)
    }
  )
  ipcMain.handle(
    'computerUsePermissions:getStatus',
    (event): Promise<ComputerUsePermissionStatusResult> => {
      requireTrustedRenderer(event)
      return computerUsePermissionStatusGate.read()
    }
  )
  ipcMain.handle(
    'computerUsePermissions:reset',
    async (event): Promise<ComputerUsePermissionResetResult> => {
      requireTrustedRenderer(event)
      const { resetComputerUsePermissions } =
        await import('../computer/macos-computer-use-permissions')
      return resetComputerUsePermissions()
    }
  )
}
