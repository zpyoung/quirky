import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { candidateEntry } from './install-candidates.mjs'
import { UnsupportedQueryError } from './workload-problems.mjs'

const START_TIMEOUT_MS = 20_000

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })

/** Runs the service on loopback with an ephemeral port and key, and no other listener. */
export async function startTrajectdb({ folder, candidatesFolder, cpus, engineMemoryMiB }) {
  const port = await freePort()
  const adminKey = randomBytes(24).toString('hex')
  const keysFile = join(folder, 'keys.txt')
  writeFileSync(keysFile, `admin:${adminKey}\n`, { mode: 0o600 })
  const child = spawn(
    candidateEntry('trajectdb', candidatesFolder),
    [
      'serve',
      '--data',
      join(folder, 'data'),
      '--bind',
      `127.0.0.1:${port}`,
      '--api-keys-file',
      keysFile,
      '--wal-fsync-every',
      '1',
      '--workers',
      String(cpus),
      '--block-cache-mb',
      String(engineMemoryMiB),
      '--disable-query-cache',
      '--drain-secs',
      '1'
    ],
    // Nothing from this process: no proxy, no token, no home.
    { env: { HOME: folder, PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'ignore', 'pipe'] }
  )
  const exited = new Promise((resolve) => child.once('close', resolve))
  let log = ''
  child.stderr.on('data', (chunk) => {
    log = (log + chunk).slice(-4000)
  })
  const origin = `http://127.0.0.1:${port}`

  async function request(path, body, key = adminKey) {
    const response = await fetch(`${origin}${path}`, {
      method: 'POST',
      headers: { 'x-api-key': key, 'content-type': 'application/json' },
      body
    })
    const text = await response.text()
    if (!response.ok) {
      const refusal = `TrajectDB answered ${response.status}: ${text.slice(0, 300)}`
      throw response.status === 429 ? new UnsupportedQueryError(refusal) : new Error(refusal)
    }
    return text
  }

  async function stop() {
    child.kill('SIGTERM')
    const stopped = await Promise.race([
      exited.then(() => true),
      delay(10_000, false, { ref: false })
    ])
    if (!stopped) {
      child.kill('SIGKILL')
      await exited
    }
  }

  const deadline = Date.now() + START_TIMEOUT_MS
  while (true) {
    const ready = await fetch(`${origin}/readyz`).then(
      (response) => response.ok,
      () => false
    )
    if (ready) {
      break
    }
    if (child.exitCode !== null || Date.now() > deadline) {
      await stop()
      throw new Error(`TrajectDB did not start: ${log}`)
    }
    await delay(20)
  }

  return {
    port,
    processId: child.pid,
    request,
    async query(sql, key) {
      const result = JSON.parse(await request('/api/v1/query', JSON.stringify({ query: sql }), key))
      return result.rows
    },
    stop
  }
}
