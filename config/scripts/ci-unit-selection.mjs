import { unitConsumers, unitSourceReaders } from './ci-unit-dependency-graph.mjs'
import {
  mayReadUnitEnvironment,
  needsFullUnitEnvironment,
  unitEnvironment
} from './ci-unit-boundaries.mjs'
import { UNIT_SETUP_FILES } from './ci-unit-files.mjs'
import { UNIT_PLAN_VERSION, unitShardMatrix } from './ci-unit-plan-evidence.mjs'
import { integrationGroup, rankFilesByDuration } from './ci-shard-assignment.mjs'
import { classifyPrJobs, isDocsOnlyPath } from './pr-code-change-scope.mjs'

const GLOBAL_UNIT_INPUTS = ['config/vitest.config.ts', ...UNIT_SETUP_FILES]
const RISKY_ROOT =
  /^src\/(?:packages|preload|relay|types|main\/(?:daemon|pty|ssh|quirkyd|sqlite|startup|browser|plugins))\//
const RISKY_NAME =
  /(?:^|[./-])(?:auth(?:entication|orization)?|permissions?|trust|security|sandbox|secrets?|credentials?|crypto|signing|certificates?|native-runtime|node-runtime|node-pty|electron|platform|darwin|macos|linux|bootstrap|toolchain)(?:[./-]|$)/i
// Graph-provable inputs: product source and isolated tooling only; everything else falls back full before the graph is read.
const PRIMARY_INPUT = /^(?:src\/|config\/scripts\/|tests\/tools\/)[\w./@-]+\.(?:[cm]?[jt]sx?|json)$/
// Global tooling shapes every suite's execution, so its edits always fall back full.
const GLOBAL_TOOLING_INPUT = /^config\/scripts\/(?:ci-|run-vitest(?:\.|-|$)|vitest-)/

export function selectUnitFiles(files, changed, graphInput) {
  const full = (reason) => ({ files, reason, full: true })
  if (!changed.length) {
    return full('Missing changed-path evidence')
  }
  if (new Set(changed).size !== changed.length) {
    return full('Broad or inconsistent change set')
  }
  // Docs-only paths are set aside first and rejoin only when the completed graph proves a reader.
  const docsOnly = changed.filter(isDocsOnlyPath)
  const primary = changed.filter((file) => !isDocsOnlyPath(file))
  if (primary.length > 20) {
    return full('Broad or inconsistent change set')
  }
  if (
    primary.some(
      (file) =>
        !PRIMARY_INPUT.test(file) ||
        /\.d\.[cm]?[jt]sx?$/.test(file) ||
        GLOBAL_TOOLING_INPUT.test(file)
    )
  ) {
    return full('Non-source or toolchain input changed')
  }
  const environments = new Set(primary.map(unitEnvironment))
  if ([...environments].some(needsFullUnitEnvironment)) {
    return full('Unverified or separately routed runtime environment changed')
  }
  const jobs = classifyPrJobs(primary)
  if (
    jobs['cross-version-wire'] ||
    jobs.shell_contracts ||
    jobs.quirkyd_browser ||
    jobs.managed_hook_node18 ||
    primary.some((file) => RISKY_ROOT.test(file) || RISKY_NAME.test(file))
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
    primary.some((file) => !graph.files.has(file)) ||
    docsOnly.some((file) => !graph.files.has(file))
  ) {
    return full('Incomplete source or test dependency graph')
  }
  const { reverse, typeOnlyConsumers, pathReaders, opaque, ambientReaders, referencedTests } = graph
  const consumesRuntimeInput = (seeds) => unitConsumers(seeds, reverse, typeOnlyConsumers)
  const usesGlobalSetup = (consumers) => GLOBAL_UNIT_INPUTS.some((input) => consumers.has(input))
  // A docs path with no graph reader evidence is unread by the suite; one missing from the graph fails closed above.
  const hasReaderEvidence = (file) =>
    reverse.has(file) || referencedTests.has(file) || unitSourceReaders(file, pathReaders).size > 0
  const effective = [...primary, ...docsOnly.filter(hasReaderEvidence)]
  if (!effective.length) {
    return full('Missing changed-path evidence')
  }
  if (effective.length > 20) {
    return full('Broad or inconsistent change set')
  }
  if (effective.some((file) => opaque.has(file) || graph.unresolved.has(file))) {
    return full('Changed input has unbounded or unresolved runtime dependencies')
  }
  const primarySet = new Set(primary)
  const tests = new Set(files)
  const affected = new Set()
  for (const file of effective) {
    const consumers = unitConsumers([file], reverse)
    if (
      /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file) &&
      (!tests.has(file) || consumers.size > 1 || referencedTests.has(file))
    ) {
      return full('Shared or separately routed test changed')
    }
    const runtimeConsumers = typeOnlyConsumers.size
      ? unitConsumers([file], reverse, typeOnlyConsumers)
      : consumers
    const readers = consumesRuntimeInput(unitSourceReaders(file, pathReaders))
    let covered = false
    for (const consumer of runtimeConsumers) {
      if (tests.has(consumer)) {
        covered = true
        break
      }
    }
    // Docs coverage may come from a test reading the path as data; source still requires an import consumer.
    if (!covered && !primarySet.has(file)) {
      for (const reader of readers) {
        if (tests.has(reader)) {
          covered = true
          break
        }
      }
    }
    if (!covered) {
      return full('No proven test coverage for changed inputs')
    }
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
  // Docs changes also bucket ambient readers in the unknown/source/tooling environments.
  const changedEnvironments = [...environments, ...(docsOnly.length ? ['unknown'] : [])]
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
