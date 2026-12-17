/**
 * Proves, with a real `expo export`, that a local-module override reaches the iOS bundle only when
 * the manifest and development variant env are set, and that production output stays untouched.
 * Run from CI with mobile/ dependencies installed. Exits non-zero with a message on any mismatch.
 */
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const mobileRoot = path.resolve(import.meta.dirname, '..')
const OVERRIDE_ID = 'mobile/src/transport/mobile-connection-path-label.ts'
const PLACEHOLDER = '__QUIRKY_OVERRIDE_MARKER__'
const MANIFEST_ENV = 'QUIRKY_MOBILE_LOCAL_MODULES_MANIFEST'
const VARIANT_ENV = 'QUIRKY_MOBILE_VARIANT'
const LOCAL_DEV_SUFFIX = '.localdev'

function fail(message) {
  console.error(`ci-export-proof: ${message}`)
  process.exit(1)
}

function exportIos(outputDir, extraEnv, { expectFailure } = {}) {
  const env = { ...process.env, CI: '1', EXPO_NO_TELEMETRY: '1' }
  delete env[MANIFEST_ENV]
  delete env[VARIANT_ENV]
  const result = spawnSync(
    'pnpm',
    [
      'exec',
      'expo',
      'export',
      '--platform',
      'ios',
      '--output-dir',
      outputDir,
      '--clear',
      '--no-bytecode'
    ],
    {
      cwd: mobileRoot,
      env: { ...env, ...extraEnv },
      stdio: expectFailure ? 'pipe' : 'inherit',
      encoding: 'utf8'
    }
  )
  if (expectFailure) {
    return result
  }
  if (result.error || result.status !== 0) {
    fail(`expo export failed (${result.error?.message ?? `exit ${result.status}`})`)
  }
}

function listFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? listFiles(path.join(directory, entry.name))
      : [path.join(directory, entry.name)]
  )
}

function readBundles(outputDir) {
  const bundles = listFiles(outputDir).filter((file) => file.endsWith('.js'))
  if (bundles.length === 0) {
    fail(`no JS bundle found under ${outputDir}`)
  }
  return bundles.map((file) => readFileSync(file, 'utf8'))
}

// expo export writes no app config, so resolve it the same way the export did, from the same env
function readBundleId(extraEnv) {
  const env = { ...process.env, CI: '1', EXPO_NO_TELEMETRY: '1' }
  delete env[MANIFEST_ENV]
  delete env[VARIANT_ENV]
  const result = spawnSync('pnpm', ['exec', 'expo', 'config', '--json', '--type', 'public'], {
    cwd: mobileRoot,
    env: { ...env, ...extraEnv },
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024
  })
  if (result.error || result.status !== 0) {
    fail(
      `expo config failed (${result.error?.message ?? `exit ${result.status}`}): ${result.stderr}`
    )
  }
  let config
  try {
    config = JSON.parse(result.stdout.slice(result.stdout.indexOf('{')))
  } catch (error) {
    fail(`cannot parse expo config output: ${error.message}`)
  }
  const bundleId = config?.ios?.bundleIdentifier
  if (typeof bundleId !== 'string') {
    fail('resolved app config has no ios.bundleIdentifier')
  }
  return bundleId
}

const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'quirky-export-proof-')))
try {
  const marker = `quirky-ci-override-${randomUUID()}`
  const overrideRoot = path.join(scratch, 'override-root')
  const overrideFile = path.join(overrideRoot, ...OVERRIDE_ID.split('/'))
  mkdirSync(path.dirname(overrideFile), { recursive: true })
  const fixture = readFileSync(path.join(mobileRoot, 'local-modules/fixtures/override-marker.tsx'))
  const source = fixture.toString('utf8')
  if (!source.includes(PLACEHOLDER)) {
    fail(`fixture is missing the ${PLACEHOLDER} placeholder`)
  }
  const overrideSource = source.replaceAll(PLACEHOLDER, marker)
  writeFileSync(overrideFile, overrideSource)
  const digest = createHash('sha256').update(overrideSource).digest('hex')

  const manifestPath = path.join(scratch, 'manifest.json')
  writeFileSync(
    manifestPath,
    JSON.stringify({ overrides: [{ id: OVERRIDE_ID, root: overrideRoot, digest }] })
  )

  const overriddenDir = path.join(scratch, 'export-overridden')
  exportIos(overriddenDir, { [MANIFEST_ENV]: manifestPath, [VARIANT_ENV]: 'local-dev' })
  if (!readBundles(overriddenDir).some((bundle) => bundle.includes(marker))) {
    fail(`override marker ${marker} is missing from the local-dev iOS bundle`)
  }
  const overriddenBundleId = readBundleId({
    [MANIFEST_ENV]: manifestPath,
    [VARIANT_ENV]: 'local-dev'
  })
  if (!overriddenBundleId.endsWith(LOCAL_DEV_SUFFIX)) {
    fail(`local-dev bundle id ${overriddenBundleId} does not end with ${LOCAL_DEV_SUFFIX}`)
  }

  const productionDir = path.join(scratch, 'export-production')
  exportIos(productionDir, {})
  if (readBundles(productionDir).some((bundle) => bundle.includes(marker))) {
    fail(`override marker ${marker} leaked into the production iOS bundle`)
  }
  const productionBundleId = readBundleId({})
  if (productionBundleId.endsWith(LOCAL_DEV_SUFFIX)) {
    fail(`production bundle id ${productionBundleId} carries ${LOCAL_DEV_SUFFIX}`)
  }

  const unguarded = exportIos(
    path.join(scratch, 'export-manifest-without-variant'),
    { [MANIFEST_ENV]: manifestPath },
    { expectFailure: true }
  )
  const unguardedOutput = `${unguarded.stdout ?? ''}${unguarded.stderr ?? ''}`
  if (unguarded.error || unguarded.status === 0) {
    fail('an export with the manifest set but no local-dev variant succeeded; it must fail')
  }
  if (!unguardedOutput.includes(`${VARIANT_ENV} is not local-dev`)) {
    fail('the manifest-without-variant export failed without the local-dev guard message')
  }

  console.log(
    `ci-export-proof: override reached the local-dev bundle (${overriddenBundleId}) and stayed out of production (${productionBundleId})`
  )
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
