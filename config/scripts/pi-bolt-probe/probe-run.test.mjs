import { spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PI_BOLT_CHECK_IDS } from '../../../src/shared/pi-bolt-harness-compatibility.ts'
import {
  CouldNotCheckError,
  parseVersions,
  readProbeLog,
  readVersions,
  runChecks
} from './probe-run.mjs'
import { findPiBolt, readOptions, runProbe } from './run-pi-bolt-probe.mjs'
import { startStandin } from './standin-model.mjs'

const VERSION_LINE = 'Pi-Bolt 1.6.0, Pi 1.10.0, darwin-arm64, JIT off'
const COMMAND_PATH = path.join(import.meta.dirname, 'run-pi-bolt-probe.mjs')

const psFailure = vi.hoisted(() => ({ matches: null }))
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal()
  const { promisify } = await import('node:util')
  const execFile = (...args) => actual.execFile(...args)
  execFile[promisify.custom] = (file, args, options) =>
    file === '/bin/ps' && psFailure.matches?.(args)
      ? Promise.reject(new Error('ps failed'))
      : promisify(actual.execFile)(file, args, options)
  return { ...actual, execFile }
})

let directory
beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'probe-run-test-'))
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(directory, { recursive: true, force: true })
})

/** A stand-in for the program: answers RPC lines and records how it was started. */
function fakePiBolt({ versionLine = VERSION_LINE, stubborn = false, settles = true } = {}) {
  const command = path.join(directory, 'pi-bolt')
  const record = path.join(directory, 'started.json')
  const termRecord = path.join(directory, 'got-sigterm')
  const lateRecord = path.join(directory, 'late-pid')
  writeFileSync(
    command,
    `#!${process.execPath}
const fs = require('node:fs')
const { spawn } = require('node:child_process')
if (process.argv.includes('--version')) {
  console.log(${JSON.stringify(versionLine)})
  process.exit(0)
}
const child = spawn('/bin/sleep', ['60'], { detached: true, stdio: 'ignore' })
const { env } = process
const models = env.PI_CODING_AGENT_DIR && env.PI_CODING_AGENT_DIR + '/models.json'
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({
  pid: process.pid,
  childPid: child.pid,
  args: process.argv.slice(2),
  cwd: process.cwd(),
  envNames: Object.keys(env),
  agentDir: env.PI_CODING_AGENT_DIR,
  offline: env.PI_OFFLINE,
  config: JSON.parse(fs.readFileSync(env.PROBE_CONFIG, 'utf8')),
  models: models && fs.existsSync(models) ? JSON.parse(fs.readFileSync(models, 'utf8')) : null
}))
const send = (record) => process.stdout.write(JSON.stringify(record) + '\\n')
const stubborn = ${stubborn}
if (stubborn) {
  process.on('SIGTERM', () => fs.writeFileSync(${JSON.stringify(termRecord)}, ''))
  setInterval(() => {}, 1000)
}
let buffer = ''
process.stdin.on('data', (chunk) => {
  const lines = (buffer + chunk).split('\\n')
  buffer = lines.pop()
  for (const line of lines) {
    const { id, type, message } = JSON.parse(line)
    const reply = (fields) => send({ id, type: 'response', command: type, ...fields })
    if (type === 'get_state') {
      reply({ success: true, data: { sessionId: 'fake' } })
    } else if (type === 'prompt' && message === '/exit') {
      process.exit(3)
    } else if (type === 'prompt' && message === '/spawn-and-exit') {
      const late = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
        detached: true,
        stdio: 'ignore'
      })
      fs.writeFileSync(${JSON.stringify(lateRecord)}, String(late.pid))
      process.exit(3)
    } else if (type === 'prompt' && message === '/noise') {
      process.stdout.write('null\\n7\\n"text"\\n[1]\\nnot json\\n')
      reply({ success: true, data: { disposition: 'handled' } })
    } else if (type === 'prompt') {
      const handled = message.startsWith('/')
      reply({ success: true, data: { disposition: handled ? 'handled' : 'started' } })
      if (!handled && ${settles}) {
        setTimeout(() => send({ type: 'agent_settled' }), 20)
      }
    } else {
      reply({ success: false, error: 'Unknown command' })
    }
  }
})
process.stdin.on('end', () => {
  if (!stubborn) process.exit(0)
})
`
  )
  chmodSync(command, 0o755)
  return {
    command,
    started: () => JSON.parse(readFileSync(record, 'utf8')),
    latePid: () => Number(readFileSync(lateRecord, 'utf8')),
    gotSigterm: () => existsSync(termRecord)
  }
}

const isAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const killIfAlive = (pid) => {
  if (isAlive(pid)) {
    process.kill(pid, 'SIGKILL')
  }
}

/** The real command, run against a fake pi-bolt. */
function startCommand(options) {
  const fake = fakePiBolt({ versionLine: 'Pi-Bolt 0.0.0, Pi 0.0.0', ...options })
  // the search path holds only the fake, so the command can never reach a real pi-bolt
  const child = spawn(process.execPath, [COMMAND_PATH], {
    env: { PATH: directory, HOME: directory, TMPDIR: directory },
    stdio: 'ignore'
  })
  const exited = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })
  return {
    fake,
    child,
    exited,
    piBoltStarted: () => vi.waitFor(() => fake.started(), { timeout: 10_000 }),
    kill() {
      child.kill('SIGKILL')
      const { pid, childPid } = fake.started()
      killIfAlive(pid)
      killIfAlive(childPid)
    }
  }
}

const check = (run, { id = 'versions', model = 'none' } = {}) => ({ id, title: id, model, run })
const working = (id) => check(async () => ({ status: 'works' }), { id })

async function outcomeOf(run, options, runOptions) {
  const [result] = await runChecks([check(run, options)], { command: 'unused', ...runOptions })
  return result
}

describe('version parsing', () => {
  it('reads both versions from the version line', () => {
    expect(parseVersions(`${VERSION_LINE}\n`)).toEqual({
      piBoltVersion: '1.6.0',
      piVersion: '1.10.0',
      platform: 'darwin-arm64'
    })
  })

  it.each(['', '1.10.0', 'Pi-Bolt 1.6.0', 'Pi 1.10.0', 'Pi-Bolt ../x, Pi 1.10.0'])(
    'rejects %j',
    (text) => {
      expect(parseVersions(text)).toBeNull()
    }
  )
})

describe('version check', () => {
  it('returns null for a file that cannot be executed', async () => {
    const command = path.join(directory, 'pi-bolt')
    writeFileSync(command, Buffer.from([0, 1, 2, 3]))
    chmodSync(command, 0o755)

    await expect(readVersions(command)).resolves.toBeNull()
  })

  it('gives up on a program that ignores SIGTERM and leaves nothing running', async () => {
    const command = path.join(directory, 'pi-bolt')
    const pidFile = path.join(directory, 'pids')
    writeFileSync(
      command,
      `#!/bin/sh
trap '' TERM
echo '${VERSION_LINE}'
/bin/sleep 45 &
echo "$$ $!" > '${pidFile}'
wait
`
    )
    chmodSync(command, 0o755)
    const pids = () => readFileSync(pidFile, 'utf8').trim().split(' ').map(Number)

    try {
      await expect(readVersions(command)).resolves.toBeNull()
      await vi.waitFor(() => expect(pids().filter(isAlive)).toEqual([]))
    } finally {
      for (const pid of existsSync(pidFile) ? pids().filter(isAlive) : []) {
        process.kill(pid, 'SIGKILL')
      }
    }
  }, 20_000)
})

describe('running checks', () => {
  it('passes outcomes through with the check identity', async () => {
    await expect(outcomeOf(async () => ({ status: 'works' }))).resolves.toEqual({
      id: 'versions',
      title: 'versions',
      model: 'none',
      status: 'works'
    })
  })

  it('turns thrown errors into results without paths', async () => {
    await expect(
      outcomeOf(async () => {
        throw new CouldNotCheckError('not signed in')
      })
    ).resolves.toMatchObject({ status: 'could-not-check', reason: 'not signed in' })
    await expect(
      outcomeOf(async ({ workspace }) => readFileSync(path.join(workspace.projectDir, 'gone')))
    ).resolves.toMatchObject({
      status: 'does-not-work',
      actual: "ENOENT: no such file or directory, open '<path>'"
    })
  })

  it('does not accept a missing outcome as a pass', async () => {
    await expect(outcomeOf(async () => undefined)).resolves.toMatchObject({
      status: 'does-not-work'
    })
  })

  it('fails a slow local check and leaves a slow Claude check unchecked', async () => {
    const hang = () => new Promise(() => {})
    const timeLimits = { local: 30, claude: 40 }

    await expect(outcomeOf(hang, { model: 'stand-in' }, { timeLimits })).resolves.toMatchObject({
      status: 'does-not-work'
    })
    await expect(outcomeOf(hang, { model: 'claude' }, { timeLimits })).resolves.toMatchObject({
      status: 'could-not-check'
    })
  })

  it('gives each check its own workspace', async () => {
    const roots = []
    const look = async ({ workspace }) => {
      roots.push(workspace.root)
      expect(existsSync(workspace.projectDir)).toBe(true)
      return { status: 'works' }
    }

    await runChecks([check(look), check(look)], { command: 'unused' })

    expect(new Set(roots).size).toBe(2)
    expect(roots.some(existsSync)).toBe(false)
  })

  it('runs no further check once interrupted', async () => {
    const interrupt = new AbortController()
    const ran = []
    let root
    const first = check(({ workspace }) => {
      ran.push('first')
      root = workspace.root
      interrupt.abort()
      return new Promise(() => {})
    })
    const second = check(async () => {
      ran.push('second')
      return { status: 'works' }
    })

    await expect(
      runChecks([first, second], {
        command: 'unused',
        timeLimits: { local: 200, claude: 200 },
        signal: interrupt.signal
      })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(ran).toEqual(['first'])
    expect(existsSync(root)).toBe(false)
  })

  it.each([
    ['any process', () => true],
    ['environments', (args) => args.some((arg) => /eww/i.test(arg))]
  ])('finishes stopping and warns when ps cannot list %s', async (_name, matches) => {
    const fake = fakePiBolt()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    try {
      const result = await outcomeOf(
        async (context) => {
          const pi = await context.startPiBolt({ model: 'claude' })
          psFailure.matches = matches
          await pi.stop()
          return { status: 'works' }
        },
        { model: 'claude' },
        { command: fake.command }
      )

      expect(result).toMatchObject({ status: 'works' })
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('may still be running'))
      expect(isAlive(fake.started().pid)).toBe(false)
    } finally {
      psFailure.matches = null
      warn.mockRestore()
      killIfAlive(fake.started().childPid)
    }
  })

  it('starts nothing for a check that has already ended', async () => {
    let context
    await outcomeOf(async (given) => {
      context = given
      return { status: 'works' }
    })

    await expect(context.startStandin(() => ({}))).rejects.toThrow('already ended')
    await expect(context.startPiBolt({ model: 'claude' })).rejects.toThrow('already ended')
  })
})

describe('process cleanup', () => {
  it.each([
    ['times out', () => new Promise(() => {})],
    [
      'throws',
      () => {
        throw new Error('boom')
      }
    ]
  ])(
    'stops everything it started when a check %s',
    async (_name, finish) => {
      const fake = fakePiBolt({ stubborn: true })
      const warn = vi.spyOn(console, 'warn')
      let root
      let url

      await runChecks(
        [
          check(async (context) => {
            root = context.workspace.root
            const standin = await context.startStandin(() => ({ text: 'ok' }))
            url = standin.url
            await context.startPiBolt({ standin })
            return finish()
          })
        ],
        { command: fake.command, timeLimits: { local: 1500, claude: 1500 } }
      )

      const { pid, childPid } = fake.started()
      await vi.waitFor(() => expect([pid, childPid].filter(isAlive)).toEqual([]))
      await expect(fetch(url)).rejects.toThrow()
      expect(existsSync(root)).toBe(false)
      expect(warn).not.toHaveBeenCalled()
      warn.mockRestore()
    },
    20_000
  )

  it.each([
    ['a tool that was running', '/exit', (fake) => fake.started().childPid],
    ['a tool started just before the crash', '/spawn-and-exit', (fake) => fake.latePid()]
  ])('stops %s when pi-bolt has already exited', async (_name, message, toolPid) => {
    const fake = fakePiBolt()
    let pid

    try {
      const result = await outcomeOf(
        async (context) => {
          const pi = await context.startPiBolt({ model: 'claude' })
          await delay(1000)
          await expect(pi.prompt(message)).rejects.toThrow('pi-bolt exited')
          pid = toolPid(fake)
          expect(isAlive(pid)).toBe(true)
          await pi.stop()
          return { status: 'works' }
        },
        { model: 'claude' },
        { command: fake.command }
      )

      expect(result).toMatchObject({ status: 'works' })
      await vi.waitFor(() => expect(isAlive(pid)).toBe(false))
    } finally {
      if (pid && isAlive(pid)) {
        process.kill(pid, 'SIGKILL')
      }
    }
  })

  it('stops a running tool when the command is interrupted', async () => {
    const run = startCommand({ settles: false })

    try {
      await run.piBoltStarted()
      run.child.kill('SIGINT')
      await run.exited
      await vi.waitFor(() => expect(isAlive(run.fake.started().childPid)).toBe(false))
    } finally {
      run.kill()
    }
  })
})

describe('starting pi-bolt', () => {
  async function start(options) {
    const fake = fakePiBolt()
    let workspace
    let standinUrl
    const result = await outcomeOf(
      async (context) => {
        workspace = context.workspace
        const standin = await context.startStandin(() => ({ text: 'ok' }))
        standinUrl = standin.url
        await context.startPiBolt({ standin, ...options })
        return { status: 'works' }
      },
      { model: options?.model === 'claude' ? 'claude' : 'stand-in' },
      { command: fake.command }
    )
    expect(result).toMatchObject({ status: 'works' })
    return { ...fake.started(), workspace, standinUrl }
  }

  const commonArgs = (workspace) => [
    '--mode',
    'rpc',
    '--no-extensions',
    '--no-skills',
    '--no-prompt-templates',
    '--no-context-files',
    '--extension',
    path.join(import.meta.dirname, 'probe-extension.mjs'),
    '--session-dir',
    workspace.sessionDir
  ]

  it('keeps a local check on the stand-in', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'not-a-real-key')

    const started = await start({ config: { block: true }, args: ['--approve'] })

    expect(started.args).toEqual([
      ...commonArgs(started.workspace),
      '--provider',
      'standin',
      '--model',
      'standin-1',
      '--approve'
    ])
    expect(started.cwd).toBe(started.workspace.projectDir)
    expect(started.agentDir).toBe(started.workspace.agentDir)
    expect(started.offline).toBe('1')
    expect(started.envNames).not.toContain('ANTHROPIC_API_KEY')
    expect(started.config).toEqual({ block: true })
    expect(started.models.providers.standin).toMatchObject({
      baseUrl: started.standinUrl,
      api: 'anthropic-messages'
    })
  })

  it('leaves the sign-in alone for a Claude check', async () => {
    vi.stubEnv('PI_CODING_AGENT_DIR', path.join(directory, 'signed-in'))
    vi.stubEnv('PI_OFFLINE', undefined)

    const started = await start({ model: 'claude' })

    expect(started.args).toEqual(commonArgs(started.workspace))
    expect(started.agentDir).toBe(path.join(directory, 'signed-in'))
    expect(started.offline).toBeUndefined()
    expect(started.models).toBeNull()
  })

  it('waits for a prompt to settle and reports rejected requests', async () => {
    const fake = fakePiBolt()

    const result = await outcomeOf(
      async (context) => {
        const pi = await context.startPiBolt({ model: 'claude' })
        const run = await pi.prompt('go')
        expect(run.events.map((event) => event.type)).toEqual(['agent_settled'])
        await expect(pi.prompt('/command')).resolves.toEqual({
          disposition: 'handled',
          events: []
        })
        await expect(pi.request({ type: 'nope' })).rejects.toThrow('Unknown command')
        await expect(pi.prompt('/exit')).rejects.toThrow('pi-bolt exited')
        return { status: 'works' }
      },
      { model: 'claude' },
      { command: fake.command }
    )

    expect(result).toMatchObject({ status: 'works' })
  })

  it('ignores lines that are not JSON objects', async () => {
    const fake = fakePiBolt()

    const result = await outcomeOf(
      async (context) => {
        const pi = await context.startPiBolt({ model: 'claude' })
        await expect(pi.prompt('/noise')).resolves.toEqual({ disposition: 'handled', events: [] })
        return { status: 'works' }
      },
      { model: 'claude' },
      { command: fake.command }
    )

    expect(result).toMatchObject({ status: 'works' })
  })

  it('fails only the waiter whose predicate throws', async () => {
    const fake = fakePiBolt()

    const result = await outcomeOf(
      async (context) => {
        const pi = await context.startPiBolt({ model: 'claude' })
        const broken = pi.waitForEvent((event) => event.message.role === 'user')
        const rejected = expect(broken).rejects.toThrow(TypeError)
        await pi.prompt('go')
        await rejected
        return { status: 'works' }
      },
      { model: 'claude' },
      { command: fake.command }
    )

    expect(result).toMatchObject({ status: 'works' })
  })
})

describe('stand-in model', () => {
  it('answers from the script and records the request', async () => {
    const standin = await startStandin((request) => ({
      text: `seen ${request.body.messages.length}`,
      toolCalls: [
        { name: 'write', input: { path: 'a' } },
        { name: 'write', input: { path: 'b' } }
      ]
    }))

    try {
      const response = await fetch(`${standin.url}/v1/messages?beta=true`, {
        method: 'POST',
        headers: { 'anthropic-beta': 'one', 'x-api-key': 'fake' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] })
      })
      const events = (await response.text())
        .split('\n')
        .filter((line) => line.startsWith('data: '))
        .map((line) => JSON.parse(line.slice(6)))

      expect(standin.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
      expect(events.filter((event) => event.content_block?.type === 'tool_use')).toHaveLength(2)
      expect(events.find((event) => event.delta?.text)?.delta.text).toBe('seen 1')
      expect(events.find((event) => event.type === 'message_delta').delta.stop_reason).toBe(
        'tool_use'
      )
      expect(standin.requests).toHaveLength(1)
      expect(standin.requests[0].headers['anthropic-beta']).toBe('one')
      expect(standin.requests[0].headers).not.toHaveProperty('x-api-key')
    } finally {
      await standin.stop()
    }
  })
})

describe('probe log', () => {
  it('is empty before the extension writes and parsed after', () => {
    const file = path.join(directory, 'log.jsonl')

    expect(readProbeLog(file)).toEqual([])
    writeFileSync(file, '{"type":"loaded"}\n')
    expect(readProbeLog(file)).toEqual([{ type: 'loaded' }])
  })
})

describe('the command', () => {
  const allWorking = PI_BOLT_CHECK_IDS.map(working)

  async function probe({ command = fakePiBolt().command, checks = allWorking, ...options } = {}) {
    const output = []
    const resultsDir = path.join(directory, 'results')
    const exitCode = await runProbe({
      command,
      checks,
      resultsDir,
      ...options,
      print: (text) => output.push(text),
      homeDir: '/Users/probe-person',
      userName: 'probe-person'
    })
    const saved = existsSync(resultsDir) ? readdirSync(resultsDir) : []
    return { exitCode, output: output.join('\n'), saved }
  }

  it('finds pi-bolt on the search path', () => {
    const { command } = fakePiBolt()

    expect(findPiBolt(`/nowhere:${directory}`)).toBe(command)
    chmodSync(command, 0o644)
    expect(findPiBolt(directory)).toBeNull()
  })

  it('exits 0 when every check works', async () => {
    await expect(probe()).resolves.toMatchObject({
      exitCode: 0,
      saved: ['1.6.0-darwin-arm64.json']
    })
  })

  it('exits 1 and names the checks with no result', async () => {
    const result = await probe({ checks: allWorking.slice(0, 2) })

    expect(result).toMatchObject({ exitCode: 1, saved: ['1.6.0-darwin-arm64.json'] })
    expect(result.output).toContain(`No result for: ${PI_BOLT_CHECK_IDS.slice(2).join(', ')}`)
  })

  it('exits 2 and saves nothing without pi-bolt', async () => {
    const result = await probe({ command: null })

    expect(result).toMatchObject({ exitCode: 2, saved: [] })
    expect(result.output).toContain('install.sh')
  })

  it('exits 2 and saves nothing when the version cannot be read', async () => {
    const { command } = fakePiBolt({ versionLine: 'something else' })

    await expect(probe({ command })).resolves.toMatchObject({ exitCode: 2, saved: [] })
  })

  it('exits 1 without saving an unsafe result', async () => {
    const checks = allWorking.with(
      0,
      check(async () => ({
        status: 'does-not-work',
        expected: 'fine',
        actual: 'saw probe-person'
      }))
    )

    const result = await probe({ checks })

    expect(result).toMatchObject({ exitCode: 1, saved: [] })
    expect(result.output).toContain('Results not saved')
  })

  const paidCheck = (run) => check(run, { id: 'signed-compaction', model: 'claude' })

  it('leaves the paid checks out, and says so, until they are asked for', async () => {
    let paidRuns = 0
    const paid = paidCheck(async () => {
      paidRuns += 1
      return { status: 'works' }
    })
    const checks = [...allWorking.filter(({ id }) => id !== paid.id), paid]

    const unasked = await probe({ checks, claude: readOptions([]).claude })
    expect(paidRuns).toBe(0)
    expect(unasked.exitCode).toBe(0)
    expect(unasked.output).toContain('--claude')

    await probe({ checks, claude: readOptions(['--claude']).claude })
    expect(paidRuns).toBe(1)
  })

  it('succeeds with a committed failure and fails once it changes', async () => {
    const closeAndReopen = (actual) =>
      allWorking.map((entry) =>
        entry.id === 'close-and-reopen'
          ? { ...entry, run: async () => ({ status: 'does-not-work', expected: 'kept', actual }) }
          : entry
      )
    const expectedDir = path.join(directory, 'results')
    const known = closeAndReopen('the known failure')

    await expect(probe({ checks: known })).resolves.toMatchObject({ exitCode: 1 })
    await expect(probe({ checks: known, expectedDir })).resolves.toMatchObject({ exitCode: 0 })
    const changed = await probe({ checks: closeAndReopen('a new failure'), expectedDir })
    expect(changed.exitCode).toBe(1)
    expect(changed.output).toMatch(/close-and-reopen: committed .*known.* says .*new failure/)
  })

  it('installs no signal handlers when imported', async () => {
    const count = () => process.listenerCount('SIGINT') + process.listenerCount('SIGTERM')
    const before = count()

    vi.resetModules()
    await import('./run-pi-bolt-probe.mjs')

    expect(count()).toBe(before)
  })

  it.each([
    ['SIGINT', 130],
    ['SIGTERM', 143]
  ])('on %s cleans up, saves nothing and exits %i', async (signal, code) => {
    const run = startCommand({ settles: false })
    const saved = path.join(
      import.meta.dirname,
      'results',
      `0.0.0-${process.platform}-${process.arch}.json`
    )

    try {
      await run.piBoltStarted()
      run.child.kill(signal)

      await expect(run.exited).resolves.toEqual({ code, signal: null })
      expect(readdirSync(directory).filter((name) => name.startsWith('pi-bolt-probe-'))).toEqual([])
      expect(existsSync(saved)).toBe(false)
      await vi.waitFor(() => expect(isAlive(run.fake.started().pid)).toBe(false))
    } finally {
      run.kill()
      rmSync(saved, { force: true })
    }
  })

  it('exits at once on a second signal', async () => {
    const run = startCommand({ settles: false, stubborn: true })

    try {
      await run.piBoltStarted()
      run.child.kill('SIGINT')
      // cleanup is under way once it has asked pi-bolt to stop
      await vi.waitFor(() => expect(run.fake.gotSigterm()).toBe(true))
      run.child.kill('SIGINT')

      await expect(run.exited).resolves.toEqual({ code: 130, signal: null })
      // only a finished cleanup would have killed a pi-bolt that ignores SIGTERM
      expect(isAlive(run.fake.started().pid)).toBe(true)
    } finally {
      run.kill()
    }
  })
})
