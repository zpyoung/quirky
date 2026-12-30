import { runProcessSync, spawnProcess } from '@quirky/process-host'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { availableParallelism, loadavg, totalmem } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withLocalCheckLock } from './local-check-lock.mjs'
import { readPinnedBunVersion, resolvePinnedBunExecutable } from './pinned-bun-executable.mjs'
import { isDirectInvocation } from './script-entry-detection.mjs'
import { resolveTsrsTypecheckCommand, supportsTsrs } from './tsrs-typecheck-compiler.mjs'

const BYTES_PER_GIB = 1024 ** 3
const STORYBOOK_PROJECT = 'config/storybook/tsconfig.json'

// Legacy tsc peak-heap estimates for the compiler benchmarks.
export const TYPECHECK_PROJECTS = [
  { config: 'config/tsconfig.node.json', heapGib: 7 },
  { config: 'config/tsconfig.tc.web.json', heapGib: 6 },
  { config: 'config/tsconfig.tc.cli.json', heapGib: 2 },
  // The catalog and browser runner share a graph without renderer unit tests.
  { config: STORYBOOK_PROJECT, heapGib: 4 },
  // Root projects exclude workspace package tests.
  { config: 'src/packages/process-host/tsconfig.test.json', heapGib: 1 }
]

// Leave room for the OS and runner agent.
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

export function parseTypecheckOptions(args, env = process.env) {
  const options = {
    compiler: 'tsrs',
    bunConcurrency: null,
    bunThreads: null,
    checkers: null,
    projects: TYPECHECK_PROJECTS
  }
  const selected = []
  for (const argument of args) {
    if (/^--compiler=(tsrs|bun)$/.test(argument)) {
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
  if (
    options.compiler !== 'bun' &&
    (options.bunConcurrency !== null || options.bunThreads !== null)
  ) {
    throw new Error('Bun concurrency and threads require --compiler=bun')
  }
  options.bunConcurrency ??= 2
  options.bunThreads ??= 4
  for (const value of [options.bunConcurrency, options.bunThreads]) {
    if (!Number.isInteger(value) || value < 1 || value > 4) {
      throw new Error('Bun concurrency and threads must be integers from 1 to 4')
    }
  }
  if (options.checkers !== null && !isPositiveInteger(options.checkers)) {
    throw new Error('Checkers must be a positive integer')
  }
  if (options.checkers !== null && options.compiler !== 'tsrs') {
    throw new Error('Checkers require --compiler=tsrs')
  }
  if (selected.length > 0) {
    options.projects = selected
  } else if (env.QUIRKY_SKIP_STORYBOOK_TYPECHECK === '1') {
    options.projects = TYPECHECK_PROJECTS.filter(({ config }) => config !== STORYBOOK_PROJECT)
  }
  return options
}

const isPositiveInteger = (value) => Number.isInteger(value) && value >= 1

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

export function selectTypecheckCompiler(
  compiler,
  { root, resolveBunExecutable, fallbackHint, platform = process.platform, arch = process.arch }
) {
  if (compiler === 'tsrs') {
    if (!supportsTsrs(platform, arch)) {
      throw new Error(`tsrs is unavailable on ${platform}/${arch}.`)
    }
    return { compiler }
  }
  if (compiler !== 'bun') {
    throw new Error(`Unknown typecheck compiler: ${compiler}`)
  }
  const bunExecutable = resolveBunExecutable(root, fallbackHint)
  if (!bunExecutable) {
    throw new Error(
      `Bun ${readPinnedBunVersion(root)} from devDependencies is missing; ${recoveryAdvice('run pnpm install', fallbackHint)}`
    )
  }
  return { compiler, bunExecutable }
}

export const TSRS_MAX_CHECKERS = 8
const TSRS_MIN_CHECKERS = 2

/**
 * Split cores left idle by the host's one-minute load across concurrent projects.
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

export function resolveTypecheckCommand(
  config,
  { compiler, bunExecutable, bunThreads, checkers = null, root }
) {
  if (compiler === 'tsrs') {
    return resolveTsrsTypecheckCommand(config, root, { checkers })
  }
  const { version } = resolveProjectCompilerInfo(config, root)
  if (version !== BUN_TYPESCRIPT_VERSION) {
    throw new Error(
      `Bun check targets TypeScript ${BUN_TYPESCRIPT_VERSION}, but ${config} resolves ${version}`
    )
  }
  return {
    program: bunExecutable,
    args: ['check', '-p', config, '--threads', String(bunThreads), '--no-pretty', '--all'],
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
  compiler = 'tsrs',
  bunExecutable,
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
  const reservationGib = compiler === 'bun' ? 4 : 7
  const slots = Math.min(
    projects.length,
    parallelism,
    compiler === 'bun' ? bunConcurrency : 2,
    Math.max(1, Math.floor(admissibleHeapGib(memoryBytes) / reservationGib))
  )
  const slotCheckers =
    compiler === 'tsrs'
      ? (checkers ?? resolveTsrsCheckers({ cores: parallelism, load, projectsInFlight: slots }))
      : null
  const failures = []
  let next = 0
  await Promise.all(
    Array.from({ length: slots }, async () => {
      while (next < projects.length) {
        const index = next++
        try {
          await checkProject(projects[index].config, {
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

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  try {
    await withLocalCheckLock(
      async () => {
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
          process.exitCode = 1
        }
      },
      { entrypoint: true }
    )
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
