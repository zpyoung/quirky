import { unitConsumers } from './ci-unit-dependency-graph.mjs'
import { UNIT_SETUP_FILES } from './ci-unit-files.mjs'
import { UNIT_PLAN_VERSION, unitShardMatrix } from './ci-unit-plan-evidence.mjs'
import { balanceFiles } from './ci-shard-assignment.mjs'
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
    !graph ||
    files.some((file) => !graph.files.has(file)) ||
    changed.some((file) => !graph.files.has(file))
  ) {
    return full('Incomplete source or test dependency graph')
  }
  const tests = new Set(files)
  const affected = new Set()
  for (const file of changed) {
    const consumers = unitConsumers([file], graph.reverse)
    if (
      /\.test\.tsx?$/.test(file) &&
      (!tests.has(file) || consumers.size > 1 || graph.referencedTests?.has(file))
    ) {
      return full('Shared or separately routed test changed')
    }
    const runtimeConsumers = graph.typeOnlyConsumers?.size
      ? unitConsumers([file], graph.reverse, graph.typeOnlyConsumers)
      : consumers
    if (GLOBAL_UNIT_INPUTS.some((input) => runtimeConsumers.has(input))) {
      return full('Vitest setup or runtime input changed')
    }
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
    for (const consumer of consumers) {
      affected.add(consumer)
    }
  }
  // Erased imports can prove changed-file reachability but cannot expose runtime loaders.
  for (const consumer of unitConsumers(graph.opaque, graph.reverse, graph.typeOnlyConsumers)) {
    affected.add(consumer)
  }
  const selected = files.filter((file) => affected.has(file))
  return selected.length < files.length
    ? { files: selected, reason: 'Transitive imports plus indirect-input consumers', full: false }
    : full('Affected tests cover the full suite')
}

// Full runs retain the ordinary matrix; narrower ready-PR plans can use fewer slots.
export const FULL_SHARD_COUNT = 5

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
      ? Math.max(
          1,
          Math.min(
            FULL_SHARD_COUNT,
            fullShardCount,
            Math.ceil(
              balanceFiles(executionFiles, 1, timings, overheadMs).shards[0].durationMs / 900_000
            ),
            executionFiles.length
          )
        )
      : fullShardCount
  return {
    version: UNIT_PLAN_VERSION,
    mode: actualMode,
    selectionAvailable: !candidate.full,
    reason: candidate.reason,
    files,
    candidateFiles: candidate.files,
    executionFiles,
    shards: unitShardMatrix(count)
  }
}
