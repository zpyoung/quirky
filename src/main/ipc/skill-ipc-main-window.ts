import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { getTrustedUIRendererWebContents } from './ui'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'

export function handleMainWindowSkillIpc<Args extends unknown[], Result>(
  channel: string,
  listener: (event: IpcMainInvokeEvent, ...args: Args) => Result,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle(channel, (event, ...args) => {
    if (getTrustedUIRendererWebContents() !== event.sender) {
      throw new Error('Unauthorized skill IPC sender')
    }
    return listener(event, ...(args as Args))
  })
}
