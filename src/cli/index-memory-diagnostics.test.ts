import { describe, expect, it } from 'vitest'
import { callMock, loggedJson, reply, run, stdout, useCli } from './cli-main-fixture'

const KB = 1024
const MB = KB * KB

/** A `diagnostics.memory` answer; pass `committed` for a host that reports private bytes. */
function snapshot(committed: boolean) {
  const priv = (bytes: number) => (committed ? { privateMemory: bytes } : {})
  return {
    app: {
      cpu: 1.25,
      memory: MB,
      ...priv(2 * MB),
      main: { cpu: 0.5, memory: 512 * KB, ...priv(MB) },
      renderer: { cpu: 0.5, memory: 384 * KB, ...priv(768 * KB) },
      other: { cpu: 0.25, memory: 128 * KB, ...priv(256 * KB) },
      history: [MB]
    },
    worktrees: [
      {
        worktreeId: 'repo::/tmp/repo/feature',
        worktreeName: 'feature',
        repoId: 'repo',
        repoName: 'Quirky',
        cpu: 2.5,
        memory: MB,
        ...priv(14 * MB),
        sessions: [
          { sessionId: 'pty-1', paneKey: null, pid: 123, cpu: 2.5, memory: MB, ...priv(14 * MB) }
        ],
        history: [MB]
      }
    ],
    host: {
      totalMemory: 8 * MB,
      freeMemory: 2 * MB,
      availableMemory: 2 * MB,
      availableMemorySource: 'free-memory',
      usedMemory: 6 * MB,
      memoryUsagePercent: 75,
      cpuCoreCount: 8,
      loadAverage1m: 1.25
    },
    processMemoryMetric: committed ? 'working-set' : 'rss',
    ...(committed ? { processCommitMetric: 'private-bytes', totalPrivateMemory: 16 * MB } : {}),
    totalCpu: 3.75,
    totalMemory: 2 * MB,
    collectedAt: 1000
  }
}

describe('quirky cli memory diagnostics', () => {
  useCli()

  it('collects and formats memory diagnostics', async () => {
    reply(snapshot(false))

    await run('diagnostics memory')

    expect(callMock).toHaveBeenCalledWith('diagnostics.memory')
    expect(stdout()).toContain('totalMemory: 2.0 MB')
    expect(stdout()).toContain(
      'processMemoryMetric: summed RSS; shared or aliased pages may repeat'
    )
    expect(stdout()).toContain('hostAvailable: 2.0 MB (free-memory)')
    expect(stdout()).toContain('app: 1.0 MB')
    expect(stdout()).toContain('- feature  1.0 MB  2.5%  1 session')
    // Back-compat: a host that never heard of committed bytes prints none.
    expect(stdout()).not.toContain('totalPrivateMemory')
    expect(stdout()).not.toContain('processCommitMetric')
  })

  it('reports committed private bytes alongside the resident figure', async () => {
    reply(snapshot(true))

    await run('diagnostics memory')

    expect(stdout()).toContain('totalMemory: 2.0 MB')
    expect(stdout()).toContain('processMemoryMetric: summed working set; shared pages may repeat')
    expect(stdout()).toContain('totalPrivateMemory: 16 MB')
    expect(stdout()).toContain(
      'processCommitMetric: summed private bytes; committed memory, counted whether resident or paged out'
    )
    expect(stdout()).toContain('- feature  1.0 MB  14 MB committed  2.5%  1 session')
  })

  it('passes committed bytes through --json untouched', async () => {
    const sent = snapshot(true)
    sent.app.other = { cpu: 0, memory: 0, privateMemory: 0 }
    reply(structuredClone(sent))

    await run('diagnostics memory --json')

    expect(loggedJson().result).toEqual(sent)
  })
})
