import { runProcessSync, spawnProcess } from '@quirky/process-host'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { availableParallelism, loadavg, totalmem } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readPinnedBunVersion, resolvePinnedBunExecutable } from './pinned-bun-executable.mjs'
import { resolveTsrsTypecheckCommand, supportsTsrs } from './tsrs-typecheck-compiler.mjs'

const BYTES_PER_GIB = 1024 ** 3

// Peak heap per project, read from `tsc --extendedDiagnostics` and rounded up. node and
// web are the expensive pair: run together they exceed a 16 GB CI runner, and an
// out-of-memory runner is killed mid-check, so the job reports a lost runner instead of a
// type error. Admission is therefore by memory, not by core count alone.
export const TYPECHECK_PROJECTS = [
  { config: 'config/tsconfig.node.json', heapGib: 7 },
  { config: 'config/tsconfig.tc.web.json', heapGib: 6 },
  { config: 'config/tsconfig.tc.cli.json', heapGib: 2 },
  // Root projects exclude workspace package tests; each runs with its package's compiler.
  { config: 'src/packages/process-host/tsconfig.test.json', heapGib: 1 }
]

// The OS, node itself, and the runner agent need their share; the rest is what tsc may hold.
export function admissibleHeapGib(totalBytes) {
  return Math.max(1, (totalBytes / BYTES_PER_GIB) * 0.75)
}

/**
 * Heaviest first, admitting another project only while it fits both the memory budget and
 * the core count. A project larger than the whole budget still runs, alone, so a small
 * machine makes progress rather than producing an empty batch forever.
 */
export function planTypecheckBatches(projects, { budgetGib, parallelism }) {
  const pending = [...projects].sort((left, right) => right.heapGib - left.heapGib)
  const batches = []

  while (pending.length > 0) {
    const batch = []
    let claimed = 0

    for (let index = 0; index < pending.length;) {
      const project = pending[index]
      const admit =
        batch.length === 0 || (batch.length < parallelism && claimed + project.heapGib <= budgetGib)

      if (admit) {
        batch.push(project)
        claimed += project.heapGib
        pending.splice(index, 1)
      } else {
        index += 1
      }
    }

    batches.push(batch)
  }

  return batches
}

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))

export function resolveProjectCompilerInfo(config, root = repoRoot) {
  const require = createRequire(join(resolve(root, dirname(config)), 'package.json'))
  const manifestPath = require.resolve('typescript/package.json')
  const { bin, version } = JSON.parse(readFileSync(manifestPath, 'utf8'))
  return { program: join(dirname(manifestPath), typeof bin === 'string' ? bin : bin.tsc), version }
}

export function resolveProjectCompiler(config, root = repoRoot) {
  return resolveProjectCompilerInfo(config, root).program
}

// Bun 1.4.3 targets TypeScript 7.0.2; compiler upgrades require a new parity comparison.
export const BUN_TYPESCRIPT_VERSION = '7.0.2'

export function parseTypecheckOptions(args) {
  const options = {
    compiler: 'auto',
    bunConcurrency: 2,
    bunThreads: 4,
    checkers: null,
    projects: TYPECHECK_PROJECTS
  }
  const selected = []
  for (const argument of args) {
    if (/^--compiler=(auto|tsrs|bun|native)$/.test(argument)) {
      options.compiler = argument.slice('--compiler='.length)
    } else if (argument.startsWith('--bun-concurrency=')) {
      options.bunConcurrency = Number(argument.slice('--bun-concurrency='.length))
    } else if (argument.startsWith('--bun-threads=')) {
      options.bunThreads = Number(argument.slice('--bun-threads='.length))
    } else if (argument.startsWith('--checkers=')) {
      options.checkers = Number(argument.slice('--checkers='.length))
    } else if (argument.startsWith('--project=')) {
      const config = argument.slice('--project='.length)
      const project = TYPECHECK_PROJECTS.find((candidate) => candidate.config === config)
      if (!project) {
        throw new Error(`Unknown typecheck project: ${config}`)
      }
      selected.push(project)
    } else {
      throw new Error(`Unknown typecheck option: ${argument}`)
    }
  }
  for (const value of [options.bunConcurrency, options.bunThreads]) {
    if (!Number.isInteger(value) || value < 1 || value > 4) {
      throw new Error('Bun concurrency and threads must be integers from 1 to 4')
    }
  }
  if (options.checkers !== null && !isPositiveInteger(options.checkers)) {
    throw new Error('Checkers must be a positive integer')
  }
  if (selected.length > 0) {
    options.projects = selected
  }
  return options
}

const isPositiveInteger = (value) => Number.isInteger(value) && value >= 1

const NATIVE_COMPILER_HINT = 'pass --compiler=native'

const recoveryAdvice = (action, fallbackHint) =>
  fallbackHint ? `${action}, or ${fallbackHint}.` : `${action}.`

/** Like resolvePinnedBunExecutable, but a probe that timed out on a busy host throws instead of reading as "missing". */
export function resolveTypecheckBunExecutable(root, fallbackHint, execute = runProcessSync) {
  let timeoutMessage
  const executable = resolvePinnedBunExecutable(root, (options) => {
    const result = execute(options)
    if (result.timedOut) {
      timeoutMessage = `Bun version probe timed out after ${options.timeoutMs} ms: ${options.program}. ${recoveryAdvice('Retry when the host is less busy', fallbackHint)}`
    }
    return result
  })
  if (timeoutMessage) {
    throw new Error(timeoutMessage)
  }
  return executable
}

/**
 * `auto` picks incremental tsrs where it ships a binary and Bun elsewhere. CI passes
 * `--compiler=bun` explicitly so its results don't depend on the runner's architecture.
 */
export function selectTypecheckCompiler(
  compiler,
  {
    root,
    resolveBunExecutable,
    fallbackHint = NATIVE_COMPILER_HINT,
    platform = process.platform,
    arch = process.arch
  }
) {
  if (compiler === 'auto') {
    compiler = supportsTsrs(platform, arch) ? 'tsrs' : 'bun'
  }
  if (compiler === 'tsrs' && !supportsTsrs(platform, arch)) {
    throw new Error(`tsrs is unavailable on ${platform}/${arch}; use --compiler=bun.`)
  }
  if (compiler === 'native' || compiler === 'tsrs') {
    return { compiler }
  }
  const bunExecutable = resolveBunExecutable(root, fallbackHint)
  if (!bunExecutable) {
    throw new Error(
      `Bun ${readPinnedBunVersion(root)} from devDependencies is missing; ${recoveryAdvice('run pnpm install', fallbackHint)}`
    )
  }
  return { compiler, bunExecutable }
}

export function typecheckBatches(projects, { compiler, bunConcurrency, memoryBytes, parallelism }) {
  return planTypecheckBatches(
    compiler === 'native'
      ? projects
      : projects.map((project) => ({ ...project, heapGib: compiler === 'tsrs' ? 7 : 4 })),
    {
      budgetGib: admissibleHeapGib(memoryBytes),
      parallelism:
        compiler === 'bun'
          ? Math.min(parallelism, bunConcurrency)
          : compiler === 'tsrs'
            ? Math.min(parallelism, 2)
            : parallelism
    }
  )
}

// Uncapped tsrs runs about 40 threads on 24 cores; 8 checkers matched its wall time with 16% less CPU.
export const TSRS_MAX_CHECKERS = 8
const TSRS_MIN_CHECKERS = 2

/**
 * tsrs otherwise starts a checker per core for every project, so checks from agents in
 * several worktrees oversubscribe the machine. Split only the cores the 1-minute load
 * average leaves idle between the projects running at once, between a floor that keeps a
 * check moving on a saturated host and the ceiling past which tsrs stops getting faster.
 * QUIRKY_TYPECHECK_CHECKERS pins the count.
 */
export function resolveTsrsCheckers({ env = process.env, cores, load, projectsInFlight }) {
  const pinned = env.QUIRKY_TYPECHECK_CHECKERS
  if (pinned !== undefined && pinned !== '') {
    const checkers = Number(pinned)
    if (!isPositiveInteger(checkers)) {
      throw new Error('QUIRKY_TYPECHECK_CHECKERS must be a positive integer')
    }
    return checkers
  }
  const ceiling = Math.max(1, Math.min(cores, TSRS_MAX_CHECKERS))
  const share = Math.floor(Math.max(0, cores - load) / Math.max(1, projectsInFlight))
  return Math.min(ceiling, Math.max(TSRS_MIN_CHECKERS, share))
}

const checkerArgs = (checkers) => (checkers ? ['--checkers', String(checkers)] : [])

export function resolveTypecheckCommand(
  config,
  { compiler, bunExecutable, bunThreads, checkers = null, root }
) {
  if (compiler === 'tsrs') {
    const command = resolveTsrsTypecheckCommand(config, root)
    return { ...command, args: [...command.args, ...checkerArgs(checkers)] }
  }
  const installedCompiler = resolveProjectCompilerInfo(config, root)
  if (compiler === 'bun' && installedCompiler.version !== BUN_TYPESCRIPT_VERSION) {
    throw new Error(
      `Bun CI compiler targets TypeScript ${BUN_TYPESCRIPT_VERSION}, but ${config} resolves ${installedCompiler.version}`
    )
  }
  if (compiler === 'bun') {
    return {
      program: bunExecutable,
      args: ['check', '-p', config, '--threads', String(bunThreads), '--no-pretty', '--all'],
      cwd: root
    }
  }
  return {
    program: process.execPath,
    args: [installedCompiler.program, '--noEmit', '-p', config, ...checkerArgs(checkers)],
    cwd: root
  }
}

function checkProject(
  config,
  { compiler, bunExecutable, bunThreads, checkers, root, spawnCompiler }
) {
  return new Promise((resolve, reject) => {
    const child = spawnCompiler({
      ...resolveTypecheckCommand(config, { compiler, bunExecutable, bunThreads, checkers, root }),
      stdio: 'inherit'
    })
    child.on('error', reject)
    child.on('close', (code, signal) => {
      if (signal) {
        reject(new Error(`${compiler} ${config} exited with signal ${signal}`))
      } else if (code !== 0) {
        reject(new Error(`${compiler} ${config} exited with code ${code}`))
      } else {
        resolve()
      }
    })
  })
}

export async function runTypecheckProjects({
  compiler = 'native',
  bunExecutable = 'bun',
  bunConcurrency = 1,
  bunThreads = 4,
  checkers = null,
  root = repoRoot,
  projects = TYPECHECK_PROJECTS,
  spawnCompiler = spawnProcess,
  memoryBytes = totalmem(),
  parallelism = availableParallelism(),
  load = loadavg()[0]
} = {}) {
  const batches = typecheckBatches(projects, { compiler, bunConcurrency, memoryBytes, parallelism })
  if (compiler === 'bun' || compiler === 'tsrs') {
    // Equal reservations let a freed slot start the next project without waiting for peers.
    const pending = batches.flat()
    const failures = []
    const slots = Math.max(0, ...batches.map((batch) => batch.length))
    const slotCheckers =
      compiler === 'tsrs'
        ? (checkers ?? resolveTsrsCheckers({ cores: parallelism, load, projectsInFlight: slots }))
        : checkers
    let next = 0
    await Promise.all(
      Array.from({ length: slots }, async () => {
        while (next < pending.length) {
          const index = next++
          try {
            await checkProject(pending[index].config, {
              compiler,
              bunExecutable,
              bunThreads,
              checkers: slotCheckers,
              root,
              spawnCompiler
            })
          } catch (reason) {
            failures.push({ index, reason })
          }
        }
      })
    )
    return failures.sort((left, right) => left.index - right.index).map(({ reason }) => reason)
  }
  // Every batch runs even after one fails, so a single broken project still reports the rest.
  const failures = []
  for (const batch of batches) {
    const results = await Promise.allSettled(
      batch.map((project) =>
        checkProject(project.config, {
          compiler,
          bunExecutable,
          bunThreads,
          checkers,
          root,
          spawnCompiler
        })
      )
    )
    for (const result of results) {
      if (result.status === 'rejected') {
        failures.push(result.reason)
      }
    }
  }
  return failures
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const options = parseTypecheckOptions(process.argv.slice(2))
  const selection = selectTypecheckCompiler(options.compiler, {
    root: repoRoot,
    resolveBunExecutable: resolveTypecheckBunExecutable
  })
  const failures = await runTypecheckProjects({ ...options, ...selection })
  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(failure.message ?? failure)
    }
    process.exit(1)
  }
}
