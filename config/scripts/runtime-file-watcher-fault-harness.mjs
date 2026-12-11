import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'

const packagedResources = process.argv[2] ? resolve(process.argv[2]) : null
const ENTRY_PATH = packagedResources
  ? join(packagedResources, 'app.asar.unpacked', 'out/main/parcel-watcher-process-entry.js')
  : resolve('out/main/parcel-watcher-process-entry.js')
const SUPERVISOR_SOURCE = resolve('src/main/ipc/parcel-watcher-process-supervisor.ts')
const WAIT_TIMEOUT_MS = 15_000
const require = createRequire(import.meta.url)

function withTimeout(promise, label) {
  return new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(
      () => rejectPromise(new Error(`Timed out waiting for ${label}`)),
      WAIT_TIMEOUT_MS
    )
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolvePromise(value)
      },
      (error) => {
        clearTimeout(timer)
        rejectPromise(error)
      }
    )
  })
}

function nextMatchingEvent(register, predicate, label) {
  return withTimeout(
    new Promise((resolveEvent) => {
      register((events) => {
        if (events.some(predicate)) {
          resolveEvent(events)
        }
      })
    }),
    label
  )
}

async function loadSupervisor(bundleDir) {
  const outfile = join(bundleDir, 'watcher-supervisor.cjs')
  await build({
    entryPoints: [SUPERVISOR_SOURCE],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    external: ['@parcel/watcher', 'electron'],
    logLevel: 'silent'
  })
  return require(outfile).WatcherProcessSupervisor
}

// Why: release cuts run this harness from older tags too; #24863 moved the child and canary into `slot`.
function watcherSlot(supervisor) {
  return supervisor.slot ?? supervisor
}

async function main() {
  if (process.platform === 'win32') {
    console.log('[runtime-file-watcher-fault] SKIP: SIGSEGV oracle is macOS/Linux only')
    return
  }
  if (packagedResources) {
    // RunAsNode does not initialize Electron's app object. Use the signed bundle's actual Resources.
    if (process.resourcesPath === undefined) {
      Object.defineProperty(process, 'resourcesPath', { value: packagedResources })
    }
  }
  if (!existsSync(ENTRY_PATH)) {
    throw new Error(`Missing ${ENTRY_PATH}; run pnpm run build:electron-vite first`)
  }

  // Why: mkdtemp/realpath/bundle/construction can fail before the body runs.
  // Keep cleanup in finally from the first successful mkdtemp onward, and clean
  // the original temp path if realpath never succeeds.
  let createdRootPath
  let bundleDir
  let rootPath
  let supervisor
  let subscription
  let watcherCanaryDir
  let eventListener = () => undefined
  let interruptionListener = () => undefined
  let rejectWatcherError
  const watcherError = new Promise((_, reject) => {
    rejectWatcherError = reject
  })
  // Attach early so a callback rejection before the race cannot become unhandled.
  watcherError.catch(() => undefined)

  try {
    createdRootPath = await mkdtemp(join(tmpdir(), 'quirky-runtime-watcher-fault-'))
    bundleDir = await mkdtemp(join(tmpdir(), 'quirky-runtime-watcher-harness-'))
    // Parcel reports canonical event paths on macOS, where tmpdir() may use the
    // /var symlink spelling. Keep the oracle in the same path domain.
    rootPath = await realpath(createdRootPath)
    const WatcherProcessSupervisor = await loadSupervisor(bundleDir)
    supervisor = new WatcherProcessSupervisor({ entryPath: ENTRY_PATH })
    subscription = await supervisor.subscribe(
      rootPath,
      (error, events) => {
        if (error) {
          // Why: throws from the async watcher callback escape main()'s try/finally
          // and skip teardown. Surface failures through a harness promise instead.
          rejectWatcherError(error)
          return
        }
        eventListener(events)
      },
      { ignore: ['.git', 'node_modules'] },
      {
        delivery: { includeDirectoryMetadata: true, maxEventsPerBatch: 200 },
        onInterruption: () => interruptionListener()
      }
    )
    watcherCanaryDir = watcherSlot(supervisor).canaryDir

    async function observeEdit(name) {
      const file = join(rootPath, name)
      const seen = nextMatchingEvent(
        (listener) => {
          eventListener = listener
        },
        (event) => event.path === file,
        name
      )
      await writeFile(file, name)
      await Promise.race([seen, watcherError])
    }

    async function crashWatcher(child) {
      if (!child?.pid) {
        throw new Error('Watcher supervisor did not expose a live child')
      }
      const restarted = withTimeout(
        new Promise((resolveWait) => {
          interruptionListener = resolveWait
        }),
        'automatic watcher resubscription'
      )
      process.kill(child.pid, 'SIGSEGV')
      await Promise.race([restarted, watcherError])
      const replacement = watcherSlot(supervisor).child
      if (!replacement?.pid || replacement.pid === child.pid) {
        throw new Error('Watcher supervisor did not replace the faulted child')
      }
      return replacement
    }

    await observeEdit('before.txt')
    const first = watcherSlot(supervisor).child
    const sidecar = packagedResources ? join(packagedResources, 'bin', 'quirky-sidecar') : null
    if (sidecar && first?.spawnfile !== sidecar) {
      throw new Error('Signed app did not discover its bundled Rust watcher')
    }
    const replacement = await crashWatcher(first)
    await observeEdit('after.txt')
    if (sidecar) {
      if (replacement.spawnfile !== sidecar) {
        throw new Error('Signed app switched away from Rust after one crash')
      }
      const fallback = await crashWatcher(replacement)
      if (!fallback.spawnargs.includes(ENTRY_PATH) || fallback.spawnfile !== process.execPath) {
        throw new Error('Signed app did not select its own packaged Parcel watcher')
      }
      await observeEdit('after-fallback.txt')
    }

    console.log(
      JSON.stringify({
        hostPid: process.pid,
        killedWatcherPid: first.pid,
        replacementWatcherPid: replacement.pid,
        hostSurvived: true,
        automaticResubscribe: true,
        postCrashEventDelivered: true,
        ...(sidecar
          ? { packagedSidecarDiscovered: true, packagedParcelFallbackDelivered: true }
          : {})
      })
    )
  } finally {
    try {
      await subscription?.unsubscribe()
    } finally {
      supervisor?.dispose()
      await Promise.all([
        createdRootPath ? rm(createdRootPath, { recursive: true, force: true }) : Promise.resolve(),
        rootPath && rootPath !== createdRootPath
          ? rm(rootPath, { recursive: true, force: true })
          : Promise.resolve(),
        bundleDir ? rm(bundleDir, { recursive: true, force: true }) : Promise.resolve()
      ])
    }
  }
  if (watcherCanaryDir && existsSync(watcherCanaryDir)) {
    throw new Error(`Watcher supervisor leaked its canary directory: ${watcherCanaryDir}`)
  }
}

await main()
