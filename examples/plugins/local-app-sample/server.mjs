import { createServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'

const token = Buffer.from(process.env.QUIRKY_SERVICE_TOKEN ?? '')
const port = Number(process.env.PORT)
const startedAt = new Date().toISOString()
let ticks = 0

function tokenMatches(header) {
  if (token.length === 0 || typeof header !== 'string') {
    return false
  }
  const given = Buffer.from(header)
  return given.length === token.length && timingSafeEqual(given, token)
}

function handleEvents(req, res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive'
  })
  const last = Number(req.headers['last-event-id'])
  let id = Number.isInteger(last) && last >= 0 ? last : 0
  const timer = setInterval(() => {
    id += 1
    ticks += 1
    res.write(`id: ${id}\nevent: tick\ndata: ${JSON.stringify({ id, at: Date.now() })}\n\n`)
  }, 2000)
  req.on('close', () => clearInterval(timer))
}

const server = createServer((req, res) => {
  if (!tokenMatches(req.headers['x-quirky-service-token'])) {
    res.writeHead(403).end('forbidden')
    return
  }
  const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
  if (req.method !== 'GET') {
    res.writeHead(405).end()
  } else if (path === '/health') {
    res.writeHead(200, { 'content-type': 'text/plain' }).end('ok')
  } else if (path === '/api/status') {
    const env = Object.keys(process.env)
      .filter((name) => name.startsWith('LOCAL_APP_SAMPLE_'))
      .sort()
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ startedAt, ticks, env }))
  } else if (path === '/events') {
    handleEvents(req, res)
  } else {
    res.writeHead(404).end()
  }
})

server.listen(port, '127.0.0.1')

process.on('SIGTERM', () => {
  server.closeAllConnections()
  server.close(() => process.exit(0))
})
