import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach } from 'vitest'
import { AgentHookServer, _internals } from './server'
import { postHook } from './hook-status-row-fixture'

/**
 * Registers per-test hooks giving each test a fresh userData directory, and stops every server it
 * started before the directory goes.
 */
export function restartableHookServers(prefix: string) {
  const servers: AgentHookServer[] = []
  let userDataPath = ''

  beforeEach(() => {
    _internals.resetCachesForTests()
    userDataPath = mkdtempSync(join(tmpdir(), prefix))
  })

  afterEach(() => {
    for (const server of servers.splice(0)) {
      server.stop()
    }
    rmSync(userDataPath, { recursive: true, force: true })
  })

  const lastStatusPath = (): string => join(userDataPath, 'agent-hooks', 'last-status.json')

  async function start(server = new AgentHookServer()): Promise<AgentHookServer> {
    servers.push(server)
    await server.start({ env: 'production', userDataPath })
    return server
  }

  async function restart(server: AgentHookServer): Promise<AgentHookServer> {
    server.flushStatusPersistSync()
    server.stop()
    return start()
  }

  return {
    start,
    restart,
    /** A server restarted after a previous run received these Claude hooks. */
    async restartAfter(...payloads: Record<string, unknown>[]): Promise<AgentHookServer> {
      const server = await start()
      for (const payload of payloads) {
        await postHook(server, payload)
      }
      return restart(server)
    },
    userDataPath: () => userDataPath,
    lastStatusPath,
    writeLastStatusText(text: string): void {
      mkdirSync(join(userDataPath, 'agent-hooks'), { recursive: true })
      writeFileSync(lastStatusPath(), text, 'utf8')
    },
    writeLastStatus(entries: Record<string, unknown>, version = 2): void {
      this.writeLastStatusText(JSON.stringify({ version, entries }))
    },
    readLastStatusText: (): string => readFileSync(lastStatusPath(), 'utf8'),
    readLastStatus: () => JSON.parse(readFileSync(lastStatusPath(), 'utf8'))
  }
}
