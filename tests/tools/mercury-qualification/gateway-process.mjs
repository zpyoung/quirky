import { spawn, execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readdirSync,
  statSync,
  lstatSync
} from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

/**
 * Creates a disposable root outside the runner's home so the sandbox can deny every path under
 * /Users while the gateway still owns its profile, HOME and TMPDIR.
 */
export function createDisposableRoot(label) {
  const root = mkdtempSync(join('/private/tmp', `mq-${label}-`))
  for (const dir of ['home', 'tmp', 'profiles', 'logs']) {
    mkdirSync(join(root, dir), { recursive: true })
  }
  return root
}

export function removeDisposableRoot(root) {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
  } catch {
    // a lingering child can still be writing; the caller records whether the root survived
  }
}

/**
 * Seatbelt profile that lets the gateway run normally but refuses Python, the Hermes Python host,
 * the runner's home and toolcaches, and any non-loopback network peer. A refused access shows up
 * as a failure in the gateway and as a Sandbox line in the unified log.
 */
export function writeSandboxProfile(root) {
  const profile = `(version 1)
(allow default)
(allow process-exec (with report))
(deny process-exec
  (regex #"(^|/)python[0-9.]*$")
  (regex #"(^|/)python[0-9.]*-config$")
  (regex #"hermes-python-host")
  (regex #"(^|/)uv$")
  (regex #"(^|/)pip[0-9.]*$"))
(deny file-read* file-write*
  (subpath "/Users")
  (subpath "/opt/homebrew")
  (subpath "/usr/local")
  (subpath "/Library/Frameworks/Python.framework")
  (subpath "/Applications"))
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*"))
(allow network-outbound (remote unix-socket))
`
  const path = join(root, 'gateway.sb')
  writeFileSync(path, profile)
  return path
}

/** Minimal environment: no inherited PATH entries for Homebrew, toolcaches or user installs. */
export function gatewayEnv(root, extra = {}) {
  return {
    HOME: join(root, 'home'),
    TMPDIR: `${join(root, 'tmp')}/`,
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    LANG: 'en_US.UTF-8',
    USER: 'mercury-qualification',
    LOGNAME: 'mercury-qualification',
    RUST_BACKTRACE: '1',
    ...extra
  }
}

/**
 * Starts one gateway process and resolves once its single startup JSON line arrives.
 * Returns the parsed startup record, the child, and timing from spawn to that line.
 */
export async function startGateway({
  binary,
  args,
  env,
  sandboxProfile,
  logPath,
  timeoutMs = 60_000,
  expectLines = 1
}) {
  const command = sandboxProfile ? '/usr/bin/sandbox-exec' : binary
  const argv = sandboxProfile ? ['-f', sandboxProfile, binary, ...args] : args
  const started = process.hrtime.bigint()
  const child = spawn(command, argv, { env, cwd: env.HOME, stdio: ['ignore', 'pipe', 'pipe'] })
  const stdoutLines = []
  const stderrChunks = []
  child.stderr.on('data', (c) => stderrChunks.push(c))
  const rl = createInterface({ input: child.stdout })
  const records = []
  const startup = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`gateway startup timed out: ${tail(stderrChunks)}`)),
      timeoutMs
    )
    child.once('exit', (code, signal) => {
      clearTimeout(timer)
      reject(
        new Error(
          `gateway exited before startup (code ${code}, signal ${signal}): ${tail(stderrChunks)}`
        )
      )
    })
    rl.on('line', (line) => {
      stdoutLines.push(line)
      const trimmed = line.trim()
      if (!trimmed.startsWith('{')) {
        return
      }
      try {
        records.push(JSON.parse(trimmed))
        if (records.length < expectLines) {
          return
        }
        clearTimeout(timer)
        resolve(expectLines === 1 ? records[0] : records)
      } catch {
        // keep waiting for a complete JSON record
      }
    })
  })
  const readyMs = Number(process.hrtime.bigint() - started) / 1e6
  rl.on('line', (line) => stdoutLines.push(line))
  const handle = {
    child,
    startup,
    readyMs,
    stdoutLines,
    stderr: () => Buffer.concat(stderrChunks).toString('utf8'),
    async stop(signal = 'SIGTERM', graceMs = 20_000) {
      if (child.exitCode !== null || child.signalCode !== null) {
        return { code: child.exitCode, signal: child.signalCode }
      }
      const exited = new Promise((resolve) =>
        child.once('exit', (code, sig) => resolve({ code, signal: sig }))
      )
      child.kill(signal)
      const timer = setTimeout(() => child.kill('SIGKILL'), graceMs)
      const result = await exited
      clearTimeout(timer)
      if (logPath) {
        writeFileSync(logPath, handle.stderr())
      }
      return result
    }
  }
  return handle
}

function tail(chunks) {
  return Buffer.concat(chunks).toString('utf8').slice(-4000)
}

/** Every descendant pid of `rootPid`, including itself. sandbox-exec execs in place, so the pid is the gateway. */
export function processTree(rootPid) {
  const out = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,rss=,pcpu=,comm='], { encoding: 'utf8' })
  const rows = out
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter((r) => r.length >= 5)
    .map(([pid, ppid, rss, pcpu, ...comm]) => ({
      pid: +pid,
      ppid: +ppid,
      rssKb: +rss,
      cpu: +pcpu,
      comm: comm.join(' ')
    }))
  const byParent = new Map()
  for (const r of rows) {
    if (!byParent.has(r.ppid)) {
      byParent.set(r.ppid, [])
    }
    byParent.get(r.ppid).push(r)
  }
  const result = []
  const stack = rows.filter((r) => r.pid === rootPid)
  while (stack.length) {
    const r = stack.pop()
    result.push(r)
    stack.push(...(byParent.get(r.pid) ?? []))
  }
  return result
}

/** CPU seconds (user+sys) consumed so far by one pid, from ps cputime. */
export function cpuSeconds(pid) {
  try {
    const t = execFileSync('/bin/ps', ['-o', 'cputime=', '-p', String(pid)], {
      encoding: 'utf8'
    }).trim()
    const parts = t.split(':').map(Number)
    return parts.reduce((acc, v) => acc * 60 + v, 0)
  } catch {
    return null
  }
}

/** Samples RSS and CPU of a set of process trees for `durationMs` and summarizes them. */
export async function sampleIdle(rootPids, durationMs, intervalMs = 1000) {
  const cpuStart = rootPids.map(cpuSeconds)
  const samples = []
  const until = Date.now() + durationMs
  while (Date.now() < until) {
    const trees = rootPids.map(processTree)
    samples.push({
      rssKb: trees.flat().reduce((a, r) => a + r.rssKb, 0),
      processes: trees.flat().length
    })
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  const cpuEnd = rootPids.map(cpuSeconds)
  const cpuUsed = cpuEnd.reduce((a, v, i) => a + ((v ?? 0) - (cpuStart[i] ?? 0)), 0)
  const rss = samples.map((s) => s.rssKb)
  return {
    duration_s: durationMs / 1000,
    rss_mib_max: round(Math.max(...rss) / 1024),
    rss_mib_mean: round(rss.reduce((a, v) => a + v, 0) / rss.length / 1024),
    cpu_seconds: round(cpuUsed),
    cpu_percent_of_one_core: round((cpuUsed / (durationMs / 1000)) * 100),
    process_count_max: Math.max(...samples.map((s) => s.processes))
  }
}

/** Apparent bytes under a directory, without following symlinks. */
export function diskBytes(dir) {
  let total = 0
  const walk = (p) => {
    const st = lstatSync(p)
    if (st.isDirectory()) {
      for (const e of readdirSync(p)) {
        walk(join(p, e))
      }
    } else {
      total += st.size
    }
  }
  try {
    walk(dir)
  } catch {
    return null
  }
  return total
}

/** Allocated bytes reported by du, which counts SQLite WAL and sparse files the way the disk sees them. */
export function duBytes(dir) {
  try {
    const kb = execFileSync('/usr/bin/du', ['-sk', dir], { encoding: 'utf8' }).split(/\s+/)[0]
    return Number(kb) * 1024
  } catch {
    return null
  }
}

/** Relative file listing of a profile directory, for sanitized layout evidence. */
export function listTree(dir, prefix = '') {
  const out = []
  let entries = []
  try {
    entries = readdirSync(join(dir, prefix))
  } catch {
    return out
  }
  for (const e of entries.sort()) {
    const rel = prefix ? `${prefix}/${e}` : e
    const st = statSync(join(dir, rel))
    if (st.isDirectory()) {
      out.push(`${rel}/`, ...listTree(dir, rel))
    } else {
      out.push(`${rel} (${(st.mode & 0o777).toString(8)})`)
    }
  }
  return out
}

export function round(v) {
  return Math.round(v * 100) / 100
}
