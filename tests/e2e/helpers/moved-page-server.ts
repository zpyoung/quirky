// Serves one page that stays where it is and one address that leads to another.
import { createServer } from 'node:http'
import { z } from 'zod'

export async function startMovedPageServer() {
  const server = createServer(({ url }, response) => {
    if (url === '/moved') {
      response.writeHead(302, { location: '/landed' }).end()
      return
    }
    response
      .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      .end(`<!doctype html><title>${url}</title><h1>${url}</h1>`)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = z.object({ port: z.number() }).parse(server.address())
  const address = (path: string) => `http://127.0.0.1:${port}${path}`
  return {
    guide: address('/guide'),
    moved: address('/moved'),
    landed: address('/landed'),
    async stop() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}
