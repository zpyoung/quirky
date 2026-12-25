import { spawn } from 'node:child_process'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'

const SAMPLE_MS = 50
const PAGE_BYTES = 4096
const CLOCK_TICKS_PER_SECOND = 100

/** Every live process of the group: the worker, and a service it started. */
function groupMembers(group) {
  return readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .flatMap((id) => {
      try {
        const stat = readFileSync(`/proc/${id}/stat`, 'utf8')
        const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
        return Number(fields[2]) === group && fields[0] !== 'Z'
          ? [{ id: Number(id), rssBytes: Number(fields[21]) * PAGE_BYTES }]
          : []
      } catch {
        return []
      }
    })
}

/** User and system time and the largest resident memory of a running process. */
export function processCost(processId) {
  const stat = readFileSync(`/proc/${processId}/stat`, 'utf8')
  const [utime, stime] = stat
    .slice(stat.lastIndexOf(')') + 2)
    .split(' ')
    .slice(11, 13)
  const [, peak] = readFileSync(`/proc/${processId}/status`, 'utf8').match(/VmHWM:\s+(\d+) kB/)
  return {
    cpuSeconds: (Number(utime) + Number(stime)) / CLOCK_TICKS_PER_SECOND,
    peakRssBytes: Number(peak) * 1024
  }
}

/** The largest resident memory of a process since the last call for it. */
export function takePeakRss(processId) {
  const { peakRssBytes } = processCost(processId)
  writeFileSync(`/proc/${processId}/clear_refs`, '5')
  return peakRssBytes
}

export const allocatedBytes = (folder) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .reduce((total, entry) => total + statSync(join(entry.parentPath, entry.name)).blocks * 512, 0)

function killGroup(group) {
  try {
    process.kill(-group, 'SIGKILL')
  } catch (error) {
    if (error.code !== 'ESRCH') {
      throw error
    }
  }
}

const describe = (errors) =>
  errors.trim().split('\n').slice(-6).join('\n') || 'exited_with_an_error'

export const acceptsConnections = (port) =>
  new Promise((resolve) => {
    const socket = connect({ port, host: '127.0.0.1' })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })

const running = new Set()
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    running.forEach(killGroup)
    process.exit(1)
  })
}

/**
 * Runs one worker in its own process group, on the trial's processors and with an empty
 * environment, so no credential, proxy or product setting reaches a candidate.
 */
export async function runTrialProcess({ script, args, home, limits, onOutput }) {
  const child = spawn(
    'taskset',
    ['--cpu-list', `0-${limits.cpus - 1}`, process.execPath, script, ...args],
    {
      cwd: home,
      detached: true,
      env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', TZ: 'UTC' },
      stdio: ['ignore', 'pipe', 'pipe']
    }
  )
  const group = child.pid
  running.add(group)
  let failure = null
  let errors = ''
  let peakRssBytes = 0
  child.stderr.on('data', (chunk) => {
    errors = (errors + chunk).slice(-2000)
  })
  child.stdout.on('data', (chunk) => onOutput?.(String(chunk), () => killGroup(group)))
  const deadline = Date.now() + limits.trialSeconds * 1000
  const sampler = setInterval(() => {
    const rssBytes = groupMembers(group).reduce((total, member) => total + member.rssBytes, 0)
    peakRssBytes = Math.max(peakRssBytes, rssBytes)
    if (rssBytes > limits.treeRssMiB * 1024 * 1024) {
      failure = 'memory_limit'
    } else if (Date.now() > deadline) {
      failure = 'time_limit'
    }
    if (failure) {
      killGroup(group)
    }
  }, SAMPLE_MS)
  const { code, signal } = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (exitCode, exitSignal) => resolve({ code: exitCode, signal: exitSignal }))
  }).finally(() => clearInterval(sampler))
  await delay(SAMPLE_MS)
  const leftProcesses = groupMembers(group).length
  killGroup(group)
  running.delete(group)
  return {
    failure: failure ?? (code === 0 ? null : signal ? `killed_by_${signal}` : describe(errors)),
    leftProcesses,
    peakTreeRssMiB: Math.round(peakRssBytes / 1024 / 1024)
  }
}
