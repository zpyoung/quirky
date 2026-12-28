import { build, preview } from 'vite'

export type UiGalleryServer = {
  baseUrl: string
  stop: () => Promise<void>
}

export async function startUiGalleryServer(): Promise<UiGalleryServer> {
  const configFile = 'tests/ui-gallery/vite.config.mts'
  await build({ configFile })
  const server = await preview({ configFile, preview: { host: '127.0.0.1', port: 0 } })
  const address = server.httpServer.address()
  if (!address || typeof address === 'string') {
    await server.close()
    throw new Error('UI gallery did not bind a TCP port')
  }
  return { baseUrl: `http://127.0.0.1:${address.port}`, stop: () => server.close() }
}
