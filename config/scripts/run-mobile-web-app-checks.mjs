import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { mobileWebAppModuleClosure } from './build-mobile-web-app-bundle.mjs'
import { readRouteSnapshot } from './mobile-web-app-route-snapshot.mjs'
import { PAGE_ROUTE_MODULES } from './mobile-web-app-page-route-modules.mjs'
import { spawnProcess } from '@quirky/process-host'

const require = createRequire(import.meta.url)
const mobileWebVitestArgs = ['run', '--config', 'config/vitest.config.ts']
const mobileWebCheckArgs = [
  ...mobileWebVitestArgs,
  'config/scripts/mobile-web-app-',
  'config/scripts/build-mobile-web-app-bundle.test.mjs',
  'config/scripts/packaged-terminal-webgl-glyphs.test.mjs'
]

// The one case a manual branch dispatch may run on its own. Keyed by the short name the
// workflow offers; anything else is rejected before a process is spawned, so an unchecked
// name can never reach Vitest (or a shell) as a test filter.
export const MOBILE_WEB_RENDER_DISPATCH_CASES = new Map([
  ['render', 'config/scripts/mobile-web-app-render.test.mjs']
])

export async function prepareRouteSnapshot(file, collect = mobileWebAppModuleClosure) {
  rmSync(file, { force: true })
  const routes = []
  for (const route of new Set(PAGE_ROUTE_MODULES.values())) {
    const closure = await collect(['app/_layout', 'app/h/_layout', route])
    routes.push({ route, closure })
  }
  writeFileSync(file, JSON.stringify({ version: 1, routes }))
}

export async function withPreparedRouteSnapshot(file, run) {
  try {
    for (const route of new Set(PAGE_ROUTE_MODULES.values())) {
      if (!readRouteSnapshot(route, file)) {
        throw new Error(`Prepared mobile route snapshot is missing ${route}`)
      }
    }
    return await run(file)
  } finally {
    rmSync(file, { force: true })
  }
}

export async function withRouteSnapshot(run, collect = mobileWebAppModuleClosure) {
  const directory = mkdtempSync(join(tmpdir(), 'quirky-route-snapshot-'))
  try {
    const file = join(directory, 'routes.json')
    await prepareRouteSnapshot(file, collect)
    return await withPreparedRouteSnapshot(file, run)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

/** @returns {Promise<void>} */
function runTests(file, testArgs = mobileWebCheckArgs, extraArgs = process.argv.slice(2)) {
  return new Promise((resolve, reject) => {
    const child = spawnProcess({
      program: process.execPath,
      args: [
        join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs'),
        ...testArgs,
        ...extraArgs
      ],
      env: {
        ...process.env,
        QUIRKY_BACKGROUND_LAUNCH: '1',
        QUIRKY_MOBILE_WEB_ROUTE_SNAPSHOT: file
      },
      stdio: 'inherit'
    })
    child.once('error', reject)
    child.once('close', (code, signal) => {
      if (code === 0 && signal === null) {
        resolve()
      } else {
        reject(new Error(`Mobile web checks failed (code=${code}, signal=${signal})`))
      }
    })
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--prepare-route-snapshot') {
    if (process.argv.length !== 4) {
      throw new Error('Expected --prepare-route-snapshot FILE')
    }
    await prepareRouteSnapshot(process.argv[3])
  } else if (process.argv[2] === '--dispatch-case') {
    if (process.argv.length !== 4) {
      throw new Error('Expected --dispatch-case CASE')
    }
    // The allowlist value, not the typed name, is the only thing that reaches Vitest.
    const caseFile = MOBILE_WEB_RENDER_DISPATCH_CASES.get(process.argv[3])
    if (!caseFile) {
      throw new Error(`Unknown mobile web render dispatch case: ${process.argv[3]}`)
    }
    const runCase = (file) => runTests(file, [...mobileWebVitestArgs, caseFile], [])
    const preparedSnapshot = process.env.QUIRKY_MOBILE_WEB_PREPARED_ROUTE_SNAPSHOT
    await (preparedSnapshot
      ? withPreparedRouteSnapshot(preparedSnapshot, runCase)
      : withRouteSnapshot(runCase))
  } else if (process.env.QUIRKY_MOBILE_WEB_PREPARED_ROUTE_SNAPSHOT) {
    await withPreparedRouteSnapshot(process.env.QUIRKY_MOBILE_WEB_PREPARED_ROUTE_SNAPSHOT, runTests)
  } else {
    await withRouteSnapshot(runTests)
  }
}
