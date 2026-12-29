import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { defaultExclude, defineConfig } from 'vitest/config'
import { UNIT_INCLUDE, UNIT_EXCLUDE, UNIT_SETUP_FILES } from './scripts/ci-unit-files.mjs'
import TimingSequencer from './scripts/ci-unit-sequencer.mjs'
import RuntimeSequencer from './scripts/vitest-runtime-sequencer.mjs'
import { getNodeRuntimeInclude } from './scripts/vitest-node-runtime-files.mjs'
import { nodeRuntimePool } from './scripts/vitest-node-runtime-pool'
import { ordinaryVitestPoolFiles, readPlannedVitestPoolFiles } from './scripts/vitest-pool-plan.mjs'
import { createWorkspaceSourceResolver } from './scripts/workspace-source-exports.mjs'

const balancedShards = process.env.QUIRKY_BALANCE_UNIT_SHARDS === '1'
const measurementFile = 'src/main/foreign-sqlite-readers/foreign-sqlite-reader-event-loop.test.ts'
const paletteMeasurementFile =
  'src/renderer/src/lib/palette-match/palette-match-performance.test.ts'
const measurementFiles = [measurementFile, paletteMeasurementFile]
const poolCandidates = readPlannedVitestPoolFiles()
const nodeRuntimeInclude =
  process.versions.bun || poolCandidates.length ? getNodeRuntimeInclude() : []
const pooledFiles = ordinaryVitestPoolFiles(poolCandidates, nodeRuntimeInclude, measurementFiles)
const transforms = {
  define: {
    QUIRKY_FEATURE_WALL_ENABLED: 'true',
    // Why: tests only interpolate it; they must not depend on the checkout's HEAD.
    QUIRKY_BUILD_COMMIT: JSON.stringify('0'.repeat(40)),
    // A dark switch set to 'main' in the env (`QUIRKY_SIDEBAR_INPUTS=main pnpm vitest`) is on in tests.
    ...createRequire(import.meta.url)('./dark-build-switches.cjs').turnedOnDarkBuildDefines()
  },
  resolve: {
    alias: [
      ...createWorkspaceSourceResolver(process.cwd(), { includeDirectSources: true }).aliases,
      { find: '@renderer', replacement: resolve('src/renderer/src') },
      { find: '@', replacement: resolve('src/renderer/src') },
      { find: 'fs/promises', replacement: 'node:fs/promises' },
      { find: 'fs', replacement: 'node:fs' },
      { find: 'os', replacement: 'node:os' }
    ]
  }
}
const testOptions = {
  environment: 'node',
  clearMocks: false,
  ...(balancedShards ? { silent: 'passed-only' as const } : {}),
  // Persistent transforms can miss source additions; only explicit cache experiments opt in.
  fsModuleCache: Boolean(process.env.QUIRKY_UNIT_MODULE_CACHE_PATH),
  ...(process.env.QUIRKY_UNIT_MODULE_CACHE_PATH
    ? { fsModuleCachePath: process.env.QUIRKY_UNIT_MODULE_CACHE_PATH }
    : {}),
  env: { QUIRKY_VITEST_RUNTIME: 'node' },
  server: { deps: { inline: ['zod'] } },
  // Node's storage globals and V8 retention checks require the existing child flags.
  execArgv: ['--no-experimental-webstorage', '--expose-gc'],
  setupFiles: UNIT_SETUP_FILES.map((file) => resolve(file)),
  include: UNIT_INCLUDE,
  exclude: balancedShards ? UNIT_EXCLUDE : defaultExclude,
  hookTimeout: 60_000,
  testTimeout: 30_000
}
const nodeProject = {
  extends: false,
  ...transforms,
  test: {
    ...testOptions,
    name: process.versions.bun ? 'node-runtime' : 'node',
    env: { QUIRKY_VITEST_RUNTIME: process.versions.bun ? 'node-runtime' : 'node' },
    include: process.versions.bun ? nodeRuntimeInclude : UNIT_INCLUDE,
    exclude: [
      ...testOptions.exclude,
      ...measurementFiles,
      ...(process.versions.bun ? [] : pooledFiles)
    ],
    sequence: { groupOrder: 1 },
    ...(process.versions.bun
      ? { pool: 'node-runtime', poolRunner: nodeRuntimePool }
      : { pool: 'forks' })
  }
}
const bunProject = {
  extends: false,
  ...transforms,
  test: {
    ...testOptions,
    name: 'bun',
    env: { QUIRKY_VITEST_RUNTIME: 'bun' },
    pool: 'forks',
    exclude: [...testOptions.exclude, ...nodeRuntimeInclude, ...measurementFiles, ...pooledFiles],
    sequence: { groupOrder: 1 }
  }
}
const ordinaryRuntimeProject = process.versions.bun ? bunProject : nodeProject
const projects = [
  ...(process.versions.bun ? [bunProject] : []),
  nodeProject,
  ...(pooledFiles.length
    ? [
        {
          ...ordinaryRuntimeProject,
          test: {
            ...ordinaryRuntimeProject.test,
            name: `${ordinaryRuntimeProject.test.name}-pooled`,
            include: pooledFiles,
            exclude: [
              ...testOptions.exclude,
              ...measurementFiles,
              ...(process.versions.bun ? nodeRuntimeInclude : [])
            ],
            isolate: false
          }
        }
      ]
    : []),
  // Keep the event-loop measurement free of other suites without weakening its limits.
  {
    ...nodeProject,
    test: {
      ...nodeProject.test,
      name: 'node-measurement',
      include: [measurementFile],
      exclude: testOptions.exclude,
      maxWorkers: 1,
      sequence: { groupOrder: 2 }
    }
  },
  // Preserve the palette test's runtime and budgets while keeping other suites off its CPU.
  {
    ...ordinaryRuntimeProject,
    test: {
      ...ordinaryRuntimeProject.test,
      name: 'palette-measurement',
      include: [paletteMeasurementFile],
      exclude: testOptions.exclude,
      maxWorkers: 1,
      sequence: { groupOrder: 3 }
    }
  }
]

const unitConfig = defineConfig({
  ...transforms,
  test: {
    ...testOptions,
    sequence: { sequencer: balancedShards ? TimingSequencer : RuntimeSequencer },
    ...(balancedShards
      ? {
          reporters: ['default', resolve('config/scripts/ci-unit-timing-reporter.mjs')]
        }
      : {}),
    projects
  }
})

// @storybook/addon-vitest starts its config search one directory above Storybook's config.
const storybookConfigDir = resolve(import.meta.dirname, 'storybook')
const runningFromStorybook =
  process.env.VITEST_STORYBOOK === 'true' &&
  process.env.STORYBOOK_CONFIG_DIR &&
  resolve(process.env.STORYBOOK_CONFIG_DIR) === storybookConfigDir

export default runningFromStorybook
  ? defineConfig({ test: { projects: [resolve(storybookConfigDir, 'vitest.config.ts')] } })
  : unitConfig
