import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const scriptUrl = new URL('./local-check-lock.mjs', import.meta.url)
const script = fileURLToPath(scriptUrl)
const macOptions = { skip: process.platform !== 'darwin', timeout: 8_000 }
const localEnv = { ...process.env }
delete localEnv.GITHUB_ACTIONS
delete localEnv.RUNNER_ENVIRONMENT
delete localEnv.QUIRKY_LOCAL_CHECK_PROCESS_GROUP

const cli = (...args) => [script, '--', ...args]
const print = [process.execPath, '-e', 'console.log("ran")']

function start(t, args, { env = localEnv, cwd } = {}) {
  const child = spawn(process.execPath, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (data) => (stdout += data))
  child.stderr.setEncoding('utf8').on('data', (data) => (stderr += data))
  t.after(() => child.kill('SIGKILL'))
  const closed = once(child, 'close').then(([code, signal]) => ({ code, signal, stdout, stderr }))
  return { child, closed }
}

async function busy(t, options) {
  const result = await start(t, cli(...print), options).closed
  assert.equal(result.code, 75, result.stderr)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /deferred.*another.*check/i)
}

async function waitForHolder(t, run) {
  const reader = createInterface({ input: run.child.stdout })
  t.after(() => reader.close())
  const lines = reader[Symbol.asyncIterator]()
  const { value } = await lines.next()
  if (value == null) {
    assert.fail((await run.closed).stderr || 'workload did not become ready')
  }
  assert.match(value, /^ready \d+$/)
  const pid = Number(value.split(' ')[1])
  let released = false
  t.after(() => {
    if (released) {
      return
    }
    try {
      process.kill(pid, 'SIGKILL')
    } catch (error) {
      if (error.code !== 'ESRCH') {
        throw error
      }
    }
  })
  return {
    lines,
    release: () => {
      process.kill(pid, 'SIGUSR2')
      released = true
    }
  }
}

const hold = `
  await new Promise((resolve) => {
    const watchdog = setTimeout(() => process.exit(70), 10_000);
    process.once('SIGUSR2', () => { clearTimeout(watchdog); resolve(); });
    process.once('SIGTERM', () => console.log('cancelling'));
    console.log('ready ' + process.pid);
  });
`

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'quirky check '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test(
  'the imported lock excludes a separate checkout until its action completes',
  macOptions,
  async (t) => {
    const cwd = scratch(t)
    const otherCwd = join(cwd, 'other')
    mkdirSync(otherCwd)
    const holder = start(
      t,
      [
        '--input-type=module',
        '-e',
        `
        import { withLocalCheckLock } from ${JSON.stringify(scriptUrl.href)};
        await withLocalCheckLock(() => withLocalCheckLock(async () => { ${hold} }));
      `
      ],
      { cwd, env: { ...localEnv, HOME: cwd, TMPDIR: cwd } }
    )
    const gate = await waitForHolder(t, holder)
    const otherEnv = { ...localEnv, HOME: otherCwd, TMPDIR: otherCwd, GITHUB_ACTIONS: 'true' }
    await busy(t, {
      cwd: otherCwd,
      env: { ...otherEnv, CI: 'true', RUNNER_ENVIRONMENT: 'self-hosted' }
    })
    const hosted = await start(t, cli(...print), {
      cwd: otherCwd,
      env: { ...otherEnv, RUNNER_ENVIRONMENT: 'github-hosted' }
    }).closed
    assert.equal(hosted.code, 0, hosted.stderr)
    assert.equal(hosted.stdout, 'ran\n')

    gate.release()
    const finished = await holder.closed
    assert.equal(finished.code, 0, finished.stderr)
    const next = await start(t, cli(...print), { cwd: otherCwd }).closed
    assert.equal(next.code, 0, next.stderr)
    assert.equal(next.stdout, 'ran\n')
  }
)

test(
  'a shell aggregate and a Node-spawned launcher share the check scope',
  macOptions,
  async (t) => {
    const cwd = scratch(t)
    const entry = join(cwd, 'check entry.mjs')
    writeFileSync(
      entry,
      `
    import { withLocalCheckLock } from ${JSON.stringify(scriptUrl.href)};
    await withLocalCheckLock(() => {
      console.log(JSON.stringify([process.cwd(), process.argv[2]]));
      return 37;
    }, { entrypoint: true });
  `
    )
    const runChild = `
    const { spawnSync } = require('node:child_process');
    const result = spawnSync(process.execPath, process.argv.slice(1), { stdio: 'inherit' });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  `
    const argument = 'space, $HOME and "quotes"'
    const command = cli(
      '/bin/sh',
      '-c',
      '"$@"',
      'aggregate',
      process.execPath,
      '-e',
      runChild,
      ...cli(process.execPath, entry, argument)
    )
    for (const args of [command, [entry, argument]]) {
      const result = await start(t, args, { cwd }).closed
      assert.equal(result.code, 37, result.stderr)
      assert.deepEqual(JSON.parse(result.stdout), [realpathSync(cwd), argument])
    }
  }
)

for (const signal of ['SIGPIPE', 'SIGUSR1']) {
  test(`the launcher preserves a workload's ${signal}`, macOptions, async (t) => {
    const result = await start(
      t,
      cli('/bin/sh', '-c', 'kill "-$1" "$$"', 'signal', signal.slice(3))
    ).closed
    assert.equal(result.signal, signal, result.stderr)
  })
}

for (const signal of ['SIGKILL', 'SIGTERM']) {
  test(
    `the lock survives ${signal} of the launcher until its surviving workload exits`,
    macOptions,
    async (t) => {
      const intermediate = `
      const { spawn } = require('node:child_process');
      spawn(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(hold)}], { stdio: 'inherit' }).unref();
    `
      const holder = start(t, cli(process.execPath, '-e', intermediate))
      const gate = await waitForHolder(t, holder)
      const exited = once(holder.child, 'exit')
      assert.equal(holder.child.kill(signal), true)
      if (signal === 'SIGKILL') {
        assert.deepEqual(await exited, [null, signal])
      } else {
        assert.equal((await gate.lines.next()).value, 'cancelling')
      }
      await busy(t)

      gate.release()
      const released = await holder.closed
      assert.equal(released.signal, signal, released.stderr)
      const next = await start(t, cli(...print)).closed
      assert.equal(next.code, 0, next.stderr)
    }
  )
}
