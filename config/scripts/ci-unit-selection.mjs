import { unitConsumers, unitSourceReaders } from './ci-unit-dependency-graph.mjs'
import {
  mayReadUnitEnvironment,
  needsFullUnitEnvironment,
  unitEnvironment
} from './ci-unit-boundaries.mjs'
import { UNIT_SETUP_FILES } from './ci-unit-files.mjs'
import { UNIT_PLAN_VERSION, unitShardMatrix } from './ci-unit-plan-evidence.mjs'
import { integrationGroup, rankFilesByDuration } from './ci-shard-assignment.mjs'
import { classifyPrJobs } from './pr-code-change-scope.mjs'

const GLOBAL_UNIT_INPUTS = ['config/vitest.config.ts', ...UNIT_SETUP_FILES]
const RISKY_ROOT =
  /^src\/(?:packages|preload|relay|types|main\/(?:daemon|pty|ssh|quirkyd|sqlite|startup|browser|plugins))\//
const RISKY_NAME =
  /(?:^|[./-])(?:auth(?:entication|orization)?|permissions?|trust|security|sandbox|secrets?|credentials?|crypto|signing|certificates?|native-runtime|node-runtime|node-pty|electron|platform|darwin|macos|windows|win32|linux|wsl|bootstrap|toolchain)(?:[./-]|$)/i

export function selectUnitFiles(files, changed, graphInput) {
  const full = (reason) => ({ files, reason, full: true })
  if (!changed.length) {
    return full('Missing changed-path evidence')
  }
  if (changed.length > 20 || new Set(changed).size !== changed.length) {
    return full('Broad or inconsistent change set')
  }
  if (
    changed.some(
      (file) => !file.startsWith('src/') || !/\.(?:ts|tsx)$/.test(file) || file.endsWith('.d.ts')
    )
  ) {
    return full('Non-source or toolchain input changed')
  }
  const environments = new Set(changed.map(unitEnvironment))
  if ([...environments].some(needsFullUnitEnvironment)) {
    return full('Unverified or separately routed runtime environment changed')
  }
  const jobs = classifyPrJobs(changed)
  if (
    jobs['cross-version-wire'] ||
    jobs.shell_contracts ||
    jobs.quirkyd_browser ||
    jobs.managed_hook_node18 ||
    changed.some((file) => RISKY_ROOT.test(file) || RISKY_NAME.test(file))
  ) {
    return full('Platform, compatibility or security input changed')
  }
  let graph
  try {
    graph = typeof graphInput === 'function' ? graphInput() : graphInput
  } catch (error) {
    return full(`Dependency graph unavailable: ${String(error)}`)
  }
  if (
    !graph?.ambientReaders ||
    !graph.pathReaders ||
    !graph.unresolved ||
    files.some((file) => !graph.files.has(file)) ||
    changed.some((file) => !graph.files.has(file))
  ) {
    return full('Incomplete source or test dependency graph')
  }
  const { reverse, typeOnlyConsumers, pathReaders, opaque, ambientReaders, referencedTests } = graph
  const consumesRuntimeInput = (seeds) => unitConsumers(seeds, reverse, typeOnlyConsumers)
  const usesGlobalSetup = (consumers) => GLOBAL_UNIT_INPUTS.some((input) => consumers.has(input))
  if (changed.some((file) => opaque.has(file) || graph.unresolved.has(file))) {
    return full('Changed input has unbounded or unresolved runtime dependencies')
  }
  const tests = new Set(files)
  const affected = new Set()
  for (const file of changed) {
    const consumers = unitConsumers([file], reverse)
    if (
      /\.test\.tsx?$/.test(file) &&
      (!tests.has(file) || consumers.size > 1 || referencedTests.has(file))
    ) {
      return full('Shared or separately routed test changed')
    }
    const runtimeConsumers = typeOnlyConsumers.size
      ? unitConsumers([file], reverse, typeOnlyConsumers)
      : consumers
    let covered = false
    for (const consumer of runtimeConsumers) {
      if (tests.has(consumer)) {
        covered = true
        break
      }
    }
    if (!covered) {
      return full('No proven test coverage for changed inputs')
    }
    const readers = consumesRuntimeInput(unitSourceReaders(file, pathReaders))
    if (usesGlobalSetup(runtimeConsumers) || usesGlobalSetup(readers)) {
      return full('Vitest setup or runtime input changed')
    }
    // A directory name in a mobile fixture isn't a module dependency on the desktop renderer.
    if (
      file.startsWith('src/renderer/') &&
      [...consumers, ...(pathReaders.get(file) ?? [])].some((consumer) =>
        consumer.startsWith('mobile/')
      )
    ) {
      return full('Renderer input crosses the separate mobile workflow boundary')
    }
    for (const consumer of consumers) {
      affected.add(consumer)
    }
    for (const reader of readers) {
      affected.add(reader)
    }
  }
  const unbounded = unitConsumers(opaque, reverse, typeOnlyConsumers)
  if (usesGlobalSetup(unbounded)) {
    return full('Vitest setup has unbounded runtime dependencies')
  }
  for (const consumer of unbounded) {
    affected.add(consumer)
  }

  // Filesystem and subprocess capabilities alone do not make every host test a source reader.
  const local = []
  const external = []
  const changedEnvironments = [...environments]
  for (const reader of ambientReaders) {
    const environment = unitEnvironment(reader)
    const bucket = changedEnvironments.some((target) => mayReadUnitEnvironment(environment, target))
      ? local
      : external
    bucket.push(reader)
  }
  for (const consumer of consumesRuntimeInput(local)) {
    affected.add(consumer)
  }
  // A suite can supply opaque paths to a reader from another environment.
  for (const consumer of consumesRuntimeInput(external)) {
    if (tests.has(consumer) && environments.has(unitEnvironment(consumer))) {
      affected.add(consumer)
    }
  }
  const selected = files.filter((file) => affected.has(file))
  return selected.length < files.length
    ? { files: selected, reason: 'Transitive imports and scoped runtime inputs', full: false }
    : full('Affected tests cover the full suite')
}

export const FULL_SHARD_COUNT = 14

// Reserve setup and preflight time in the five-minute PR budget. Timings sum worker milliseconds.
const SELECTED_SHARD_BUDGET_MS = 200_000

function selectedShardCount(files, timings, overheadMs, limit) {
  const { weighted } = rankFilesByDuration(files, timings, overheadMs)
  const work = weighted.reduce((sum, file) => sum + file.durationMs, 0)
  const separate = integrationGroup(files, 2).length > 0
  return Math.min(
    limit,
    files.length,
    Math.ceil(work / SELECTED_SHARD_BUDGET_MS) + Number(separate)
  )
}

export function planUnitSelection({
  files,
  changed,
  graph,
  timings,
  overheadMs,
  event,
  reference = false,
  mode = 'full',
  fullShardCount = FULL_SHARD_COUNT,
  unavailableReason
}) {
  const eligible = event?.pull_request?.draft === false || reference
  const candidate =
    eligible && (mode === 'selected' || mode === 'shadow') && !unavailableReason
      ? selectUnitFiles(files, changed, graph)
      : { files, full: true, reason: unavailableReason ?? 'Full suite requested' }
  const actualMode = candidate.full ? 'full' : mode
  const executionFiles = actualMode === 'selected' ? candidate.files : files
  const count =
    actualMode === 'selected'
      ? selectedShardCount(executionFiles, timings, overheadMs, fullShardCount)
      : fullShardCount
  const shards = unitShardMatrix(count)
  if (integrationGroup(executionFiles, count).length) {
    shards[0].lane = 'integration'
  }
  return {
    version: UNIT_PLAN_VERSION,
    mode: actualMode,
    selectionAvailable: !candidate.full,
    reason: candidate.reason,
    files,
    candidateFiles: candidate.files,
    executionFiles,
    shards
  }
}
