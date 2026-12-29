import { unitConsumers, unitSourceReaders } from './ci-unit-dependency-graph.mjs'
import { unitEnvironment } from './ci-unit-boundaries.mjs'
import { UNIT_SETUP_FILES } from './ci-unit-files.mjs'
import { isWorkflowPath } from './ci-unit-files-workflow-contracts.mjs'
import {
  requireWorkflowContracts,
  UNIT_PLAN_VERSION,
  unitShardMatrix
} from './ci-unit-plan-evidence.mjs'
import { integrationFiles, integrationGroup, rankFilesByDuration } from './ci-shard-assignment.mjs'
import { isDocsOnlyPath } from './pr-code-change-scope.mjs'

const GLOBAL_SETUP = ['config/vitest.config.ts', ...UNIT_SETUP_FILES]
const SOURCE_INPUT =
  /^(?:src\/|(?:config|\.github)\/scripts\/|tests\/(?:tools|e2e)\/)[\w./@-]+\.(?:[cm]?[jt]sx?|json)$/
const SHARED_RUNTIME = /^src\/(?:packages|preload|relay|types)\//
const SHARED_TOOLING = /^config\/scripts\/(?:ci-unit-|ci-shard-|run-vitest(?:\.|-|$)|vitest-)/
const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/
const TEST_HARNESS = /(?:^|[./-])(?:test-(?:harness|setup|utils|fixtures)|__fixtures__)(?:[./-]|$)/
const SECURITY =
  /(?:^|[./-])(?:auth(?:entication|orization)?|permissions?|trust|security|sandbox|secrets?|credentials?|signing|certificates?|isolation|access-control|revoke)(?:[./-]|$)/i
const DESTRUCTIVE = /(?:migrat|destructive|recover|delet|remov|rollback|cleanup)/i
const REMOTE = /(?:remote|ssh|transport|wire-protocol)/i
const RISK_SUITES = {
  security:
    /^src\/main\/(?:agent-workspace-trust|runtime\/rpc\/(?:device-key-auth|mobile-auth-acl|unpaired-device-auth|ws-unauthenticated)|browser\/browser-(?:site-permission|webauthn-access)|agent-hooks\/server-(?:authority|claude-permission))/,
  destructive:
    /^src\/(?:main\/(?:persistence\/|.*(?:worktree|folder).*(?:delet|remov|recover|cancel)|.*(?:delet|remov|recover).*worktree)|cli\/handlers\/profile-state-recovery)/,
  remote:
    /^src\/main\/(?:ssh\/ssh-remote-commands|runtime\/(?:remote-runtime-(?:client|request|close)|rpc\/(?:ws-transport|unix-socket-transport|dispatcher-transport|remote-runtime-server)))/
}

function directConsumers(seeds, reverse, typeOnly, hops) {
  const found = new Set(seeds)
  let frontier = [...found]
  for (let hop = 0; hop < hops && frontier.length; hop++) {
    const next = []
    for (const file of frontier) {
      const erased = typeOnly?.get(file)
      for (const consumer of reverse.get(file) ?? []) {
        if (!found.has(consumer) && !erased?.has(consumer)) {
          found.add(consumer)
          next.push(consumer)
        }
      }
    }
    frontier = next
  }
  return found
}

export function selectUnitFiles(files, changed, graphInput, options = {}) {
  const tests = new Set(files)
  const required = requireWorkflowContracts(changed, tests)
  const full = (reason) => ({ files, reason, full: true })
  const affected = new Set(required)
  const focused = (reason) => ({
    files: files.filter((file) => affected.has(file)),
    reason,
    full: false
  })
  if (!changed.length || new Set(changed).size !== changed.length) {
    return full('Missing or inconsistent changed-path evidence')
  }
  for (const [risk, suite] of Object.entries(RISK_SUITES)) {
    if (options[risk]) {
      const owners = files.filter((file) => suite.test(file))
      if (!owners.length) {
        return full(`Missing owning tests for ${risk} inputs`)
      }
      for (const owner of owners) {
        affected.add(owner)
      }
    }
  }
  const isolated = new Set(options.isolated)
  const owned = new Set(options.owned)
  const inputs = changed.filter((file) => !isWorkflowPath(file) && !isolated.has(file))
  if (!inputs.length) {
    return affected.size
      ? focused('Required workflow and owning contracts')
      : focused('All paths have separate verification')
  }
  const primary = inputs.filter((file) => !isDocsOnlyPath(file))
  const workflowAndDocs = required.length > 0 && !primary.length
  const unavailableGraph = (reason) =>
    workflowAndDocs ? focused('Required workflow contracts; no root runtime inputs') : full(reason)
  if (
    primary.some(
      (file) =>
        (!SOURCE_INPUT.test(file) || SHARED_RUNTIME.test(file) || SHARED_TOOLING.test(file)) &&
        !tests.has(file) &&
        !owned.has(file)
    )
  ) {
    return full('Unbounded non-source, shared runtime or toolchain input changed')
  }
  let graph
  try {
    graph = typeof graphInput === 'function' ? graphInput() : graphInput
  } catch (error) {
    return unavailableGraph(`Dependency graph unavailable: ${String(error)}`)
  }
  if (
    !graph?.pathReaders ||
    !graph.files ||
    !graph.unresolved ||
    files.some((file) => !graph.files.has(file))
  ) {
    return unavailableGraph('Incomplete source or test dependency graph')
  }
  const { reverse, typeOnlyConsumers, pathReaders, opaque, referencedTests, baseIntegrations } =
    graph
  const usesGlobalSetup = (seeds) => {
    const consumers = unitConsumers(seeds, reverse, typeOnlyConsumers)
    return GLOBAL_SETUP.some((input) => consumers.has(input))
  }
  for (const file of inputs) {
    const separatelyOwned = owned.has(file)
    if (workflowAndDocs && !graph.files.has(file)) {
      continue
    }
    if (
      !separatelyOwned &&
      (!graph.files.has(file) ||
        (!tests.has(file) && (opaque.has(file) || graph.unresolved.has(file))))
    ) {
      return full('Changed input has missing or unbounded runtime evidence')
    }
    const direct = reverse.get(file) ?? new Set()
    if (
      TEST.test(file) &&
      ((!tests.has(file) && !separatelyOwned) ||
        (tests.has(file) && (direct.size || referencedTests.has(file))))
    ) {
      return full('Shared or separately routed test changed')
    }
    const knownReaders = unitSourceReaders(file, pathReaders)
    if (usesGlobalSetup([file, ...knownReaders])) {
      return full('Vitest setup or runtime input changed')
    }
    const readers = directConsumers(knownReaders, reverse, typeOnlyConsumers, 2)
    const harness = TEST_HARNESS.test(file)
    const runtime = harness
      ? unitConsumers([file], reverse, typeOnlyConsumers)
      : directConsumers([file], reverse, typeOnlyConsumers, 2)
    const callers = harness
      ? unitConsumers([file], reverse)
      : directConsumers([file], reverse, undefined, 2)
    if (
      file.startsWith('src/renderer/') &&
      [...direct, ...(pathReaders.get(file) ?? [])].some((consumer) =>
        consumer.startsWith('mobile/')
      )
    ) {
      return full('Renderer input crosses the separate mobile workflow boundary')
    }
    // The editor registers languages at startup; tokenization tests enter through the registry.
    if (file === 'src/renderer/src/lib/monaco-languages/textmate-language-registration.ts') {
      for (const test of files) {
        if (
          /^src\/renderer\/src\/lib\/monaco-languages\/[^/]+-highlighting\.test\.ts$/.test(test)
        ) {
          affected.add(test)
        }
      }
    }
    const security = SECURITY.test(file)
    const destructive = DESTRUCTIVE.test(file)
    const remote = REMOTE.test(file) || unitEnvironment(file) === 'ssh'
    const oldConsumers = baseIntegrations?.get(file)
    const integrationMatches = (test) =>
      test === file || direct.has(test) || oldConsumers?.has(test) || (harness && runtime.has(test))
    let covered = false
    for (const test of [...callers, ...readers, ...(oldConsumers ?? [])]) {
      if (tests.has(test) && (!integrationFiles.has(test) || integrationMatches(test))) {
        affected.add(test)
        covered ||= runtime.has(test) || readers.has(test) || oldConsumers?.has(test)
      }
    }
    if (!TEST.test(file)) {
      const owner = unitEnvironment(file)
      if (security || destructive || remote) {
        for (const test of files) {
          if (
            unitEnvironment(test) === owner &&
            ((security && SECURITY.test(test)) ||
              (destructive && DESTRUCTIVE.test(test)) ||
              (remote && REMOTE.test(test)))
          ) {
            affected.add(test)
          }
        }
      }
    }
    if (!covered && separatelyOwned) {
      const contract = file.startsWith('mobile/')
        ? 'config/scripts/mobile-test-change-scope.test.mjs'
        : 'config/scripts/plugin-imports.test.mjs'
      if (!tests.has(contract)) {
        throw new Error(`Missing required owning contract: ${contract}`)
      }
      affected.add(contract)
    } else if (!covered && !isDocsOnlyPath(file)) {
      return full('No proven test coverage for changed inputs')
    }
  }
  return affected.size
    ? focused('Changed tests, direct callers, known readers and owning contracts')
    : full('No affected unit files requested')
}

export const FULL_SHARD_COUNT = 14

// Reserve setup and preflight time in the five-minute PR budget. Timings sum worker milliseconds.
const SELECTED_SHARD_BUDGET_MS = 200_000

function selectedShardCount(files, timings, overheadMs, limit) {
  const { weighted } = rankFilesByDuration(files, timings, overheadMs)
  const work = weighted.reduce((sum, file) => sum + file.durationMs, 0)
  return Math.min(limit, files.length, Math.ceil(work / SELECTED_SHARD_BUDGET_MS))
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
  unavailableReason,
  options
}) {
  const eligible = event?.pull_request?.draft === false || reference
  const workflowPaths = changed.filter(isWorkflowPath)
  const required = requireWorkflowContracts(workflowPaths, new Set(files))
  const candidate =
    eligible && (mode === 'selected' || mode === 'shadow') && !unavailableReason
      ? selectUnitFiles(files, changed, graph, options)
      : { files, full: true, reason: unavailableReason ?? 'Full suite requested' }
  const actualMode = candidate.full ? 'full' : mode
  const executionFiles = actualMode === 'selected' ? candidate.files : files
  if (!executionFiles.length) {
    throw new Error('Unit execution selected without any affected files')
  }
  if (required.some((file) => !executionFiles.includes(file))) {
    throw new Error('Unit execution is missing required workflow contracts')
  }
  const count =
    actualMode === 'selected'
      ? selectedShardCount(executionFiles, timings, overheadMs, fullShardCount)
      : fullShardCount
  const shards = unitShardMatrix(count)
  if (actualMode !== 'selected' && integrationGroup(executionFiles, count).length) {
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
    workflowPaths,
    workflowContracts: required,
    shards
  }
}
