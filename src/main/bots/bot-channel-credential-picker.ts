import { BrowserWindow } from 'electron'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { showSingleFlightOpenDialog } from '../ipc/single-flight-open-dialog'

const MAX_CREDENTIAL_BYTES = 32 * 1024

export async function pickBotChannelCredentialFile(title: string): Promise<string | null> {
  const result = await showSingleFlightOpenDialog(
    {
      title,
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }]
    },
    BrowserWindow.getFocusedWindow()
  )
  const path = result.canceled ? undefined : result.filePaths[0]
  if (path === undefined) {
    return null
  }
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size > MAX_CREDENTIAL_BYTES) {
        throw new Error('invalid credential file')
      }
      const buffer = Buffer.allocUnsafe(MAX_CREDENTIAL_BYTES + 1)
      const { bytesRead } = await file.read(buffer)
      if (bytesRead > MAX_CREDENTIAL_BYTES) {
        throw new Error('invalid credential file')
      }
      return buffer.toString('utf8', 0, bytesRead)
    } finally {
      await file.close()
    }
  } catch {
    throw new Error('Could not read the selected credentials JSON file.')
  }
}
