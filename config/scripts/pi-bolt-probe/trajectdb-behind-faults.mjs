import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createTcpServer } from 'node:net'
import path from 'node:path'
import { eventually } from './harness-bridge-host.mjs'

const EXPORTED = 'quirky-observe'

async function freePort() {
  const server = createTcpServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  server.close()
  await once(server, 'close')
  return port
}

const EMPTY_EXPORT = JSON.stringify({
  resourceSpans: [
    {
      resource: { attributes: [{ key: 'service.name', value: { stringValue: EXPORTED } }] },
      scopeSpans: [{ spans: [] }]
    }
  ]
})

/** The spans of an export, or null for what the store sends to prove itself. */
function exportedSpans(body) {
  const { resource, scopeSpans } = JSON.parse(body).resourceSpans[0]
  const service = resource.attributes.find(({ key }) => key === 'service.name')
  return service?.value.stringValue === EXPORTED ? scopeSpans[0].spans : null
}

function withSpans(body, spans) {
  const payload = JSON.parse(body)
  payload.resourceSpans[0].scopeSpans[0].spans = spans
  return JSON.stringify(payload)
}

export const valueOf = ({ attributes }, name) => {
  const value = attributes.find(({ key }) => key === name)?.value
  return value?.stringValue ?? (value?.intValue === undefined ? undefined : Number(value.intValue))
}

/** The program on the data folder that `host` would give its own store in `storeFolder`. */
export async function startHostTrajectdb(host, program, storeFolder) {
  const dataFolder = path.join(storeFolder, 'trajectdb')
  mkdirSync(dataFolder, { recursive: true })
  await host.ensureApiKey(dataFolder)
  const database = await startTrajectdb(program, dataFolder, host.apiKeyFile(dataFolder))
  await database.up()
  return database
}

/** Points the host's store at the running program, as a person who started it would. */
export async function connectToTrajectdb(owner, { port }) {
  await owner.configure({ engine: 'trajectdb', port, program: null, dataFolder: null })
  await owner.check()
}

/**
 * The real program behind a proxy that can act as an overloaded, partial or slow one. A single
 * TrajectDB never answers 429 or a partial success by itself, so the proxy does it in its place.
 *
 * `faults` holds what happens to the next exports, oldest first. Each gets `{ spans, forward,
 * answer }`, where `forward(spans)` writes to the real program. `exports` lists every one that came,
 * with what was `written` of it.
 */
export async function startTrajectdb(program, dataFolder, keyFile) {
  const [port, backend] = [await freePort(), await freePort()]
  const faults = []
  const exports = []
  let child = null
  let proxy = null

  async function pass({ url, method, headers }, body) {
    return fetch(`http://127.0.0.1:${backend}${url}`, {
      method,
      headers: { authorization: headers.authorization ?? '', 'content-type': 'application/json' },
      ...(body ? { body } : {})
    })
  }

  async function handle(request, response) {
    const chunks = []
    for await (const chunk of request) {
      chunks.push(chunk)
    }
    const body = Buffer.concat(chunks).toString('utf8')
    const answer = (status, value, headers = {}) => {
      response.writeHead(status, { 'content-type': 'application/json', ...headers })
      response.end(typeof value === 'string' ? value : JSON.stringify(value))
    }
    const spans = request.url === '/v1/traces' ? exportedSpans(body) : null
    if (!spans) {
      const reply = await pass(request, body)
      answer(reply.status, await reply.text())
      return
    }
    const entry = { at: Date.now(), spans, written: [] }
    exports.push(entry)
    const forward = async (chosen = spans) => {
      const reply = await pass(request, withSpans(body, chosen))
      entry.written.push(...(reply.ok ? chosen : []))
      return { status: reply.status, body: await reply.text() }
    }
    const fault = faults.shift()
    if (fault) {
      await fault({ spans, forward, answer, response })
      return
    }
    const reply = await forward()
    answer(reply.status, reply.body)
  }

  async function up() {
    mkdirSync(path.join(dataFolder, 'db'), { recursive: true })
    child = spawn(
      program,
      [
        'serve',
        `--data=${path.join(dataFolder, 'db')}`,
        `--bind=127.0.0.1:${backend}`,
        `--api-keys-file=${keyFile}`,
        '--clickhouse-tcp-port=0'
      ],
      { env: {}, stdio: 'ignore' }
    )
    await eventually('TrajectDB to be ready', async () => {
      const ready = await fetch(`http://127.0.0.1:${backend}/readyz`).catch(() => null)
      return ready?.ok
    })
    proxy = createServer((request, response) => {
      handle(request, response).catch(() => response.destroy())
    }).listen(port, '127.0.0.1')
    await once(proxy, 'listening')
  }

  async function down() {
    proxy?.closeAllConnections()
    proxy?.close()
    proxy = null
    if (child) {
      const exited = once(child, 'exit')
      child.kill()
      await exited
      child = null
    }
  }

  const apiKey = () => readFileSync(keyFile, 'utf8').trim().split(':')[1]
  return {
    port,
    faults,
    exports,
    up,
    down,
    dataFolder,
    processId: () => child?.pid ?? null,
    /** Writes `spans` as an exporter would, past the proxy. */
    write: (spans) =>
      pass(
        { url: '/v1/traces', method: 'POST', headers: { authorization: `Bearer ${apiKey()}` } },
        withSpans(EMPTY_EXPORT, spans)
      ),
    async query(sql, key = apiKey()) {
      const reply = await fetch(`http://127.0.0.1:${backend}/api/v1/query`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ query: sql })
      })
      if (!reply.ok) {
        throw new Error(`TrajectDB answered ${reply.status}`)
      }
      return (await reply.json()).rows
    },
    /** Which of its files hold `text`. */
    filesWith: (text) =>
      readdirSync(dataFolder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map(({ parentPath, name }) => path.join(parentPath, name))
        .filter((file) => readFileSync(file).includes(text))
        .map((file) => path.relative(dataFolder, file))
  }
}
