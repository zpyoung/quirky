import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getManagedStatusLineScript } from './statusline-script'

describe('getManagedStatusLineScript', () => {
  it('guards on rate_limits before sourcing the endpoint or spawning curl', () => {
    const script = getManagedStatusLineScript()
    const guardIndex = script.indexOf('*\'"rate_limits"\'*')
    const endpointIndex = script.indexOf('QUIRKY_AGENT_HOOK_ENDPOINT')
    const curlIndex = script.indexOf('curl -sS')
    expect(guardIndex).toBeGreaterThan(-1)
    expect(guardIndex).toBeLessThan(endpointIndex)
    expect(endpointIndex).toBeLessThan(curlIndex)
    expect(script).toContain('/statusline/claude')
    expect(script).toContain('--data-urlencode "payload@-"')
  })

  it('drains stdin before exiting when the pane key is missing', () => {
    const script = getManagedStatusLineScript()
    const captureIndex = script.indexOf('while IFS= read -r quirky_statusline_line')
    expect(captureIndex).toBeGreaterThan(-1)
    expect(captureIndex).toBeLessThan(script.indexOf('[ -z "$QUIRKY_PANE_KEY" ]'))
  })
})

describe('statusline curl throttle (posix behavioral)', () => {
  const LEAF_ID = '00000000-0000-4000-8000-000000000000'
  const PANE_KEY = 'tab-1:00000000-0000-4000-8000-000000000000'
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function rateLimitPayload(durationMs: number): string {
    return JSON.stringify({
      cost: { total_duration_ms: durationMs },
      rate_limits: { five_hour: { used_percentage: 12 } }
    })
  }

  function makeHarness(): {
    scriptPath: string
    dir: string
    curlLog: string
    payloadLog: string
    dateLog: string
    catLog: string
  } {
    const dir = mkdtempSync(join(tmpdir(), 'quirky-statusline-throttle-'))
    dirs.push(dir)
    const curlLog = join(dir, 'curl.log')
    const payloadLog = join(dir, 'payload.log')
    const dateLog = join(dir, 'date.log')
    const catLog = join(dir, 'cat.log')
    const scriptPath = join(dir, 'statusline.sh')
    writeFileSync(scriptPath, getManagedStatusLineScript())
    const binDir = join(dir, 'stub-bin')
    mkdirSync(binDir, { recursive: true })
    writeFileSync(
      join(binDir, 'curl'),
      `#!/bin/sh\n/bin/cat > "${payloadLog}"\nprintf 'x\\n' >> "${curlLog}"\nexit 0\n`,
      { mode: 0o755 }
    )
    writeFileSync(
      join(binDir, 'date'),
      `#!/bin/sh\nprintf 'x\\n' >> "${dateLog}"\nprintf '2000000000\\n'\n`,
      { mode: 0o755 }
    )
    writeFileSync(join(binDir, 'cat'), `#!/bin/sh\nprintf 'x\\n' >> "${catLog}"\n/bin/cat "$@"\n`, {
      mode: 0o755
    })
    return { scriptPath, dir, curlLog, payloadLog, dateLog, catLog }
  }

  function runScript(
    scriptPath: string,
    dir: string,
    payload: string,
    paneKey = PANE_KEY
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn('sh', [scriptPath], {
        env: {
          PATH: `${join(dir, 'stub-bin')}:${process.env.PATH ?? ''}`,
          TMPDIR: dir,
          QUIRKY_AGENT_HOOK_PORT: '65535',
          QUIRKY_AGENT_HOOK_TOKEN: 'test-token',
          QUIRKY_PANE_KEY: paneKey
        },
        stdio: ['pipe', 'ignore', 'pipe']
      })
      let stderr = ''
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString()
      })
      child.on('error', reject)
      child.on('close', (code) => {
        if (code === 0) {
          resolve()
        } else {
          reject(new Error(`statusline script exited ${code}: ${stderr}`))
        }
      })
      child.stdin.write(payload)
      child.stdin.end()
    })
  }

  function lineCount(logPath: string): number {
    try {
      return readFileSync(logPath, 'utf8').split('\n').filter(Boolean).length
    } catch {
      return 0
    }
  }

  function stampPathFor(dir: string, leafId = LEAF_ID): string {
    return join(dir, `quirky-claude-statusline-last-${leafId}`)
  }

  it('spawns one curl and no capture or clock subprocesses across 30 rapid ticks', async () => {
    const { scriptPath, dir, curlLog, dateLog, catLog } = makeHarness()
    for (let index = 0; index < 30; index += 1) {
      await runScript(scriptPath, dir, rateLimitPayload(1_000 + index * 100))
    }
    expect(lineCount(curlLog)).toBe(1)
    expect(lineCount(dateLog)).toBe(0)
    expect(lineCount(catLog)).toBe(0)
    expect(readFileSync(stampPathFor(dir), 'utf8')).toMatch(/^[0-9]+$/)
  })

  it('posts again once the interval has elapsed', async () => {
    const { scriptPath, dir, curlLog } = makeHarness()
    await runScript(scriptPath, dir, rateLimitPayload(1_000))
    await runScript(scriptPath, dir, rateLimitPayload(16_000))
    expect(lineCount(curlLog)).toBe(2)
  })

  it('stays bounded and keeps a valid stamp under overlapping same-pane ticks', async () => {
    const { scriptPath, dir, curlLog } = makeHarness()
    // Why: the stamp check/write is deliberately lock-free — a lock could wedge the feed closed,
    // and fail-open is the contract — so a truly concurrent burst may post more than once,
    // bounded by the overlap width. The deterministic invariants are: every overlapping run
    // exits 0, the raced stamp still lands valid, and it throttles the very next ticks.
    await Promise.all(
      Array.from({ length: 10 }, () => runScript(scriptPath, dir, rateLimitPayload(1_000)))
    )
    const burstPosts = lineCount(curlLog)
    expect(burstPosts).toBeGreaterThanOrEqual(1)
    expect(readFileSync(stampPathFor(dir), 'utf8')).toBe('1')
    for (let index = 0; index < 5; index += 1) {
      await runScript(scriptPath, dir, rateLimitPayload(2_000 + index * 100))
    }
    expect(lineCount(curlLog)).toBe(burstPosts)
  })

  it('preserves multiline payloads while capturing stdin with shell builtins', async () => {
    const { scriptPath, dir, payloadLog } = makeHarness()
    const payload = JSON.stringify(JSON.parse(rateLimitPayload(1_000)), null, 2)
    await runScript(scriptPath, dir, payload)
    expect(readFileSync(payloadLog, 'utf8')).toBe(payload)
  })

  it('fails open on a garbage stamp even early in a session', async () => {
    const { scriptPath, dir, curlLog } = makeHarness()
    writeFileSync(stampPathFor(dir), 'not-a-number')
    await runScript(scriptPath, dir, rateLimitPayload(1_000))
    expect(lineCount(curlLog)).toBe(1)
    expect(readFileSync(stampPathFor(dir), 'utf8')).toMatch(/^[0-9]+$/)
  })

  it('fails open and repairs a leading-zero stamp instead of dying in arithmetic', async () => {
    const { scriptPath, dir, curlLog } = makeHarness()
    // Why: 008 is all-digits but invalid octal inside $(( )) — under dash the old digits-only
    // check made the script abort before rewriting the stamp, wedging this pane's feed dark.
    writeFileSync(stampPathFor(dir), '008')
    await runScript(scriptPath, dir, rateLimitPayload(1_000))
    expect(lineCount(curlLog)).toBe(1)
    expect(readFileSync(stampPathFor(dir), 'utf8')).toBe('1')
  })

  it('uses the clock fallback when the payload omits session duration', async () => {
    const { scriptPath, dir, curlLog, dateLog } = makeHarness()
    const payload = '{"rate_limits":{"five_hour":{"used_percentage":12}}}'
    await runScript(scriptPath, dir, payload)
    await runScript(scriptPath, dir, payload)
    expect(lineCount(curlLog)).toBe(1)
    expect(lineCount(dateLog)).toBe(2)
  })

  it('uses only the stable leaf id for temp files', async () => {
    const { scriptPath, dir, curlLog } = makeHarness()
    const paneKey = `${'path/segment/'.repeat(30)}tab:${LEAF_ID}`
    await runScript(scriptPath, dir, rateLimitPayload(1_000), paneKey)
    await runScript(scriptPath, dir, rateLimitPayload(2_000), paneKey)
    expect(lineCount(curlLog)).toBe(1)
    expect(readFileSync(stampPathFor(dir), 'utf8')).toBe('1')
  })

  it('keeps legacy numeric pane ids isolated by tab', async () => {
    const { scriptPath, dir, curlLog } = makeHarness()
    await runScript(scriptPath, dir, rateLimitPayload(1_000), 'legacy-tab-a:1')
    await runScript(scriptPath, dir, rateLimitPayload(1_000), 'legacy-tab-b:1')
    expect(lineCount(curlLog)).toBe(2)
    expect(readFileSync(stampPathFor(dir, 'legacy-tab-a_1'), 'utf8')).toBe('1')
    expect(readFileSync(stampPathFor(dir, 'legacy-tab-b_1'), 'utf8')).toBe('1')
  })

  it('never touches curl or the stamp for payloads without rate_limits', async () => {
    const { scriptPath, dir, curlLog, dateLog } = makeHarness()
    await runScript(scriptPath, dir, '{"model":{"id":"claude-fable-5"}}')
    expect(lineCount(curlLog)).toBe(0)
    expect(lineCount(dateLog)).toBe(0)
    expect(() => readFileSync(stampPathFor(dir), 'utf8')).toThrow()
  })
})
