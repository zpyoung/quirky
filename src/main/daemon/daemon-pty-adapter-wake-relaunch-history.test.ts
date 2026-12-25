import './mock-descendant-sweep'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { readFileSync, rmSync } from 'node:fs'
import { Terminal } from '@xterm/headless'
import { DaemonPtyAdapter } from './daemon-pty-adapter'
import type { DaemonServer } from './daemon-server'
import { getHistorySessionDirName } from './history-paths'
import { createMockSubprocess, startDaemonAdapterHarness } from './daemon-pty-adapter-test-harness'
import type * as DaemonHealthModule from './daemon-health'
import type * as DaemonTccAttributionModule from './daemon-tcc-attribution'
import type { TerminalCheckpointFile } from './types'

const { getMacDaemonSystemResolverHealthMock, getMacDaemonTccAttributionHealthMock } = vi.hoisted(
  () => ({
    getMacDaemonSystemResolverHealthMock: vi.fn(
      async (): Promise<'unknown' | 'unhealthy'> => 'unknown'
    ),
    getMacDaemonTccAttributionHealthMock: vi.fn(
      async (): Promise<'intact' | 'severed' | 'unknown'> => 'unknown'
    )
  })
)

vi.mock('./daemon-health', async (importOriginal) => {
  const actual = await importOriginal<typeof DaemonHealthModule>()
  return {
    ...actual,
    getMacDaemonSystemResolverHealth: getMacDaemonSystemResolverHealthMock
  }
})

vi.mock('./daemon-tcc-attribution', async (importOriginal) => {
  const actual = await importOriginal<typeof DaemonTccAttributionModule>()
  return {
    ...actual,
    getMacDaemonTccAttributionHealth: getMacDaemonTccAttributionHealthMock
  }
})

/** Drives the adapter's own periodic save, which has no public trigger. */
class SavingDaemonPtyAdapter extends DaemonPtyAdapter {
  savePeriodically(sessionIds: string[]): Promise<unknown> {
    return this.checkpointSessions(sessionIds, { final: false })
  }
}

describe('daemon history across a wake and a relaunch', () => {
  let dir: string
  let socketPath: string
  let tokenPath: string
  let server: DaemonServer
  let adapter: DaemonPtyAdapter
  let history: SavingDaemonPtyAdapter
  let lastSubprocess: ReturnType<typeof createMockSubprocess>
  let spawnedShellEnvs: (Record<string, string> | undefined)[]

  beforeEach(async () => {
    spawnedShellEnvs = []
    const harness = await startDaemonAdapterHarness(({ env }) => {
      spawnedShellEnvs.push(env)
      lastSubprocess = createMockSubprocess()
      return lastSubprocess
    })
    dir = harness.dir
    socketPath = harness.socketPath
    tokenPath = harness.tokenPath
    server = harness.server
    adapter = harness.adapter
    getMacDaemonSystemResolverHealthMock.mockReset()
    getMacDaemonSystemResolverHealthMock.mockResolvedValue('unknown')
    getMacDaemonTccAttributionHealthMock.mockReset()
    getMacDaemonTccAttributionHealthMock.mockResolvedValue('unknown')
  })

  afterEach(async () => {
    history?.dispose()
    adapter?.dispose()
    await server?.shutdown()
    rmSync(dir, { recursive: true, force: true })
  })
  it('persists the fresh prompt directly below recovered history after wake and relaunch', async () => {
    const historyDir = join(dir, 'history')
    const promptText = 'user@host:~/project$'
    const prompt = `${promptText} `
    const worktreeId = 'wt-1::/project'
    const sessionId = `${worktreeId}@@wake1`
    const spawnOptions = { cols: 47, rows: 44, cwd: '/project', sessionId }
    const checkpointPath = join(historyDir, getHistorySessionDirName(sessionId), 'checkpoint.json')
    const checkpointRows = async (): Promise<string[]> => {
      const saved: TerminalCheckpointFile = JSON.parse(readFileSync(checkpointPath, 'utf8'))
      const terminal = new Terminal({
        cols: saved.cols,
        rows: saved.rows,
        scrollback: 5000,
        allowProposedApi: true
      })
      try {
        const { promise, resolve } = Promise.withResolvers<void>()
        terminal.write(saved.snapshotAnsi, resolve)
        await promise
        const buffer = terminal.buffer.active
        const rows = Array.from(
          { length: buffer.length },
          (_, row) => buffer.getLine(row)?.translateToString(true).trimEnd() ?? ''
        )
        while (rows.at(-1) === '') {
          rows.pop()
        }
        return rows
      } finally {
        terminal.dispose()
      }
    }
    history = new SavingDaemonPtyAdapter({ socketPath, tokenPath, historyPath: historyDir })

    await history.spawn(spawnOptions)
    lastSubprocess._simulateData(`${prompt}echo BEFORE\r\nBEFORE\r\n${prompt}`)
    await history.shutdown(sessionId, { immediate: true, keepHistory: true })
    await history.spawn(spawnOptions)
    history.ackColdRestore(sessionId)
    lastSubprocess._simulateData(`${prompt}echo AFTER\r\nAFTER\r\n${prompt}`)
    await history.savePeriodically([sessionId])

    // A final save on disconnect would mask a stale first checkpoint after waking.
    const historyRows = [
      `${prompt}echo BEFORE`,
      'BEFORE',
      promptText,
      `${prompt}echo AFTER`,
      'AFTER'
    ]
    expect(await checkpointRows()).toEqual([...historyRows, promptText])
    await history.disconnectOnly()

    history = new SavingDaemonPtyAdapter({ socketPath, tokenPath, historyPath: historyDir })
    const { alive } = await history.reconcileOnStartup(new Set([worktreeId]))
    expect(alive).toEqual([sessionId])
    lastSubprocess._simulateData(`echo RELAUNCH\r\nRELAUNCH\r\n${prompt}`)
    await history.savePeriodically([sessionId])

    expect(await checkpointRows()).toEqual([
      ...historyRows,
      `${prompt}echo RELAUNCH`,
      'RELAUNCH',
      promptText
    ])
  })

  it('gives the shell that replaces a slept pane the same worktree history as a new one', async () => {
    const spawnOptions = {
      cols: 80,
      rows: 24,
      worktreeId: 'wt-1::/project',
      historyIsolationEnabled: true,
      shellOverride: '/bin/bash'
    }
    history = new SavingDaemonPtyAdapter({
      socketPath,
      tokenPath,
      historyPath: join(dir, 'history')
    })

    const { id: sessionId } = await history.spawn(spawnOptions)
    lastSubprocess._simulateData('user@host:~/project$ ')
    await history.shutdown(sessionId, { immediate: true, keepHistory: true })
    await history.spawn({ ...spawnOptions, sessionId })

    expect(spawnedShellEnvs).toHaveLength(2)
    const [newShell, replacementShell] = spawnedShellEnvs
    expect(newShell?.HISTFILE).toMatch(/\/terminal-history\/[0-9a-f]{16}\/bash_history$/)
    expect(replacementShell).toMatchObject({
      HISTFILE: newShell?.HISTFILE,
      QUIRKY_HISTFILE: newShell?.HISTFILE
    })
  })
})
