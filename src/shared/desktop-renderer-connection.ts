// The connection id this machine's windows call the runtime under.

const PREFIX = 'desktop-renderer:'

export function desktopRendererConnectionId(webContentsId: number, generation: number): string {
  return `${PREFIX}${webContentsId}:${generation}`
}

/** The calling window, so a change it made is not echoed back to it. */
export function desktopRendererWebContentsId(connectionId: string | undefined): number | undefined {
  if (!connectionId?.startsWith(PREFIX)) {
    return undefined
  }
  const id = Number(connectionId.slice(PREFIX.length).split(':')[0])
  return Number.isInteger(id) ? id : undefined
}
