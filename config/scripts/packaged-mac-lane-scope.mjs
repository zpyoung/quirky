import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { matchesGlob } from 'node:path'
import { pathToFileURL } from 'node:url'

const SHARED_PATHS = [
  '.github/workflows/local-modules-package.yml',
  '.github/workflows/macos-packaged-startup.yml',
  '.github/workflows/release-javascript.yml',
  '.github/actions/restore-packaged-native-helpers/**',
  'config/scripts/packaged-mac-lane-scope.mjs',
  'config/scripts/release-javascript-artifact.mjs',
  'config/scripts/ci-packaged-native-helpers.mjs',
  'config/module-lab/**',
  'config/build-plugins/renderer-react-compiler.ts',
  'config/scripts/run-electron-vite-build.mjs',
  'config/scripts/project-renderer-web-client.mjs',
  'config/electron-builder.config.cjs',
  'electron.vite.config.ts',
  'src/main/local-modules/**',
  'src/shared/local-modules/**',
  'tests/e2e/packaged-module-overrides.spec.ts',
  'tests/e2e/packaged-local-modules-*.spec.ts',
  'tests/e2e/helpers/local-modules-*.ts',
  'tests/e2e/helpers/packaged-old-quirky.ts',
  'tests/e2e/helpers/quirky-app.ts'
]

/** The changes each packaged macOS qualification covers, in GitHub path-filter syntax. */
export const PACKAGED_MAC_LANES = {
  startup: [
    ...SHARED_PATHS,
    'src/main/hang-watchdog/**',
    'tests/e2e/macos-packaged-startup.spec.ts',
    'tests/e2e/packaged-plugin-pilots.spec.ts',
    'tests/e2e/packaged-plugin-swap.spec.ts',
    'tests/e2e/packaged-issues.spec.ts',
    'tests/e2e/helpers/issues-pilot.ts',
    'tests/e2e/packaged-pipelines.spec.ts',
    'tests/e2e/helpers/pipelines-pilot.ts',
    'tests/e2e/packaged-workstreams.spec.ts',
    'tests/e2e/helpers/workstreams-pilot.ts',
    'package.json',
    'pnpm-lock.yaml'
  ],
  modules: [
    ...SHARED_PATHS,
    'config/scripts/local-modules-*',
    'config/scripts/ci-packaged-native-helpers.test.mjs',
    'src/**/local-modules-*',
    'src/**/LocalModule*',
    'src/cli/handlers/dev.ts',
    'src/cli/specs/dev.ts'
  ]
}

/** Which qualifications a change needs; both when none of the files explains the workflow run. */
export function packagedMacLanes(files) {
  const selected = Object.fromEntries(
    Object.entries(PACKAGED_MAC_LANES).map(([lane, paths]) => [
      lane,
      files.some((file) => paths.some((path) => matchesGlob(file, path)))
    ])
  )
  return Object.values(selected).includes(true) ? selected : { startup: true, modules: true }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = execFileSync(
    'git',
    ['diff', '--name-only', '--no-renames', '-z', 'HEAD^1', 'HEAD'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  )
    .split('\0')
    .filter(Boolean)
  for (const [lane, selected] of Object.entries(packagedMacLanes(files))) {
    console.log(`${lane}=${selected}`)
    appendFileSync(process.env.GITHUB_OUTPUT, `${lane}=${selected}\n`)
  }
}
