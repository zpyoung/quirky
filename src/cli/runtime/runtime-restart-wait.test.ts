import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getRuntimeRestartMarkerPath } from '../../shared/runtime-restart-marker'
import { RuntimeRestartWait } from './runtime-restart-wait'
import { runtimeRestartingError } from './runtime-restarting-error'

describe('runtime restart wait', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'quirky-restart-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  function writeMarker(writtenAt: number): void {
    writeFileSync(
      getRuntimeRestartMarkerPath(dir),
      JSON.stringify({ reason: 'update', writtenAt, pid: 2 ** 22 })
    )
  }

  it('does not retry without a restart marker', async () => {
    const wait = new RuntimeRestartWait(dir, { sleep: async () => {} })
    expect(await wait.shouldRetry()).toBe(false)
    expect(wait.restart).toBeNull()
  })

  it('retries while a fresh marker is inside the budget and stops when it is spent', async () => {
    let now = 1_000_000
    writeMarker(now)
    const wait = new RuntimeRestartWait(dir, {
      now: () => now,
      sleep: async (ms) => {
        now += ms
      },
      budgetMs: 3_000
    })
    const retries: boolean[] = []
    for (let attempt = 0; attempt < 4; attempt += 1) {
      retries.push(await wait.shouldRetry())
    }
    expect(retries).toEqual([true, true, true, false])
    expect(wait.restart).not.toBeNull()
  })

  it('tells agents the app is restarting and not to run open', async () => {
    const error = runtimeRestartingError({ reason: 'update', writtenAt: 1_000, pid: 1 }, 2_000)
    expect(error.code).toBe('runtime_unavailable')
    expect(error.message).toContain('restarting')
    expect(JSON.stringify(error.data)).toContain("Don't run 'quirky open'")
  })
})
