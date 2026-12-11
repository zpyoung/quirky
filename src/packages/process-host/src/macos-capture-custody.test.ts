import { EventEmitter, once } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { runProcess } from './run-process'

const ownedCapture = { macosCaptureCustody: true, terminationBarrier: true } as const

describe.skipIf(process.platform !== 'darwin')('macOS capture custody', () => {
  it('preserves argv, stdin, environment, exit code and bounded output', async () => {
    const onChildTerminated = vi.fn()
    const argument = 'an argument with spaces and "quotes"'
    const result = await runProcess(
      {
        ...ownedCapture,
        program: process.execPath,
        args: [
          '-e',
          `process.stdout.write(JSON.stringify([
        process.argv[1], process.env.CAPTURE_TEST, require('node:fs').readFileSync(0, 'utf8')
      ])); process.stderr.write('log tail'); process.exitCode = 7`,
          argument
        ],
        env: { CAPTURE_TEST: 'target-only environment' },
        input: 'payload',
        onChildTerminated
      },
      'tail'
    )
    expect(result).toMatchObject({ code: 7, signal: null, timedOut: false, stderr: 'log tail' })
    expect(JSON.parse(result.stdout)).toEqual([argument, 'target-only environment', 'payload'])
    expect(onChildTerminated).toHaveBeenCalledOnce()
  })

  it('preserves a missing executable error and releases the guardian after it exits', async () => {
    const evidence = new EventEmitter()
    const done = once(evidence, 'terminated')
    await expect(
      runProcess({
        ...ownedCapture,
        program: '/nonexistent-quirky-test-binary',
        onChildTerminated: () => evidence.emit('terminated')
      })
    ).rejects.toMatchObject({ code: 'ENOENT' })
    await done
  })

  it('aborts a live capture without releasing its admitted slot before the last child terminates', async () => {
    const controller = new AbortController()
    let terminationCount = 0
    let releasedWhenAborted = false
    const result = await runProcess({
      ...ownedCapture,
      program: process.execPath,
      args: [
        '-e',
        `
        const { spawn } = require('node:child_process');
        spawn(process.execPath, ['-e', \`
          process.on('SIGTERM', () => {});
          process.stderr.write('ready');
          setInterval(() => {}, 1000);
        \`], { stdio: 'inherit' }).unref();
        setInterval(() => {}, 1000);
      `
      ],
      signal: controller.signal,
      timeoutMs: 8_000,
      onStderr: (chunk) => {
        if (chunk.toString() === 'ready') {
          releasedWhenAborted = terminationCount !== 0
          controller.abort()
        }
      },
      onChildTerminated: () => {
        terminationCount += 1
      }
    })
    expect(controller.signal.aborted).toBe(true)
    expect(releasedWhenAborted).toBe(false)
    expect(result).toMatchObject({ timedOut: false, signal: 'SIGKILL', stderr: 'ready' })
    expect(terminationCount).toBe(1)
  }, 12_000)

  it('keeps a deadline distinct from a caller abort', async () => {
    const onChildTerminated = vi.fn()
    const result = await runProcess({
      ...ownedCapture,
      program: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      // This deadline crosses a real child-process boundary; fake timers cannot advance it.
      timeoutMs: 60,
      onChildTerminated
    })
    expect(result).toMatchObject({ timedOut: true })
    expect(onChildTerminated).toHaveBeenCalledOnce()
  })
})
