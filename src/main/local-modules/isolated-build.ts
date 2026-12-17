import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { LocalModuleActivationPlan } from '../../shared/local-modules/activation-plan'
import type { ActivationExecution, ActivationExecutor } from './activation-executors'

const BASELINE_SCRIPT = join('config', 'scripts', 'local-modules-isolated-build.mjs')
const DEFAULT_TIMEOUT_MS = 20 * 60 * 1000
const ERROR_PREFIX = 'ISOLATED_BUILD_ERROR '
const MAX_REASON_LENGTH = 1000

/** A checkout the isolated build starts from, matched to the installed release. */
export type IsolatedBuildBaseline = {
  checkout: string
  /** Per-file sha256 manifest for a baseline that is not a Git checkout. */
  digestManifest?: string
}

/** HEAD and every modified, staged or untracked path (repo-relative) of a Git baseline. */
export type IsolatedBuildBaselineState = { head: string | undefined; dirtyPaths: readonly string[] }

export type IsolatedBuildOverlay = { id: string; root: string; digest: string }

export type IsolatedBuildSpawn = {
  /** argv array run without a shell; never built from user text. */
  command: string
  args: readonly string[]
  signal: AbortSignal
  timeoutMs: number
  onLine: (line: string) => void
}

export type IsolatedBuildProcessResult = { exitCode: number | null; timedOut: boolean }

export type IsolatedBuildDeps = {
  /**
   * Path of local-modules-isolated-build.mjs inside the baseline checkout. The script ships with
   * the baseline, not the installed app, so it always matches the sources it builds.
   */
  scriptPath?: (baselineCheckout: string) => string
  /** Whether a path exists; the script's presence is how a baseline that predates isolated builds is detected. */
  fileExists?: (path: string) => boolean
  /** Dependency additions (`name` or `name@version`) the human approved for this plan; none by default. */
  approvedDependencies?: (plan: LocalModuleActivationPlan) => readonly string[]
  /** The node binary that runs the script. */
  nodePath: string
  /** Release commit the installed app was built from. */
  installedCommit: string | undefined
  /** Grant root of a plan source, or undefined when the grant is gone. */
  sourceRoot: (bindingId: string) => string | undefined
  /** Creates an empty owner-only directory for this plan's build output; call once, before spawning. */
  prepareOutputDir: (planId: string) => string
  /** Where this plan's build output lives. Pure: it never creates or removes anything. */
  outputPath: (planId: string) => string
  /** Writes the overlay manifest the script reads. */
  writeOverlayManifest: (path: string, overlays: readonly IsolatedBuildOverlay[]) => Promise<void>
  spawn: (request: IsolatedBuildSpawn) => Promise<IsolatedBuildProcessResult>
  report: (line: string) => void
  /**
   * Picks the baseline checkout. Without it the first source root is used when it is a Git
   * checkout at the installed commit.
   */
  chooseBaseline?: (plan: LocalModuleActivationPlan) => Promise<IsolatedBuildBaseline | undefined>
  /** HEAD of a Git checkout, or undefined when the folder is not one. Needed for the default baseline. */
  readGitHead?: (checkout: string) => Promise<string | undefined>
  /**
   * Reads the baseline's Git state without running anything from it. Undefined when the folder is
   * not a Git checkout. Required: without it no baseline can be proven clean, so the build is refused.
   */
  readBaselineState?: (checkout: string) => Promise<IsolatedBuildBaselineState | undefined>
  /** Verifies a non-Git baseline against its per-file digest manifest; true only when every file matches. */
  verifyDigestManifest?: (checkout: string, manifestPath: string) => Promise<boolean>
  /** Aborted when the owner shuts down; kills a running build. */
  signal?: AbortSignal
  timeoutMs?: number
}

function collectOverlays(
  plan: LocalModuleActivationPlan,
  sourceRoot: IsolatedBuildDeps['sourceRoot']
): IsolatedBuildOverlay[] | string {
  const overlays: IsolatedBuildOverlay[] = []
  for (const source of plan.sources) {
    const root = sourceRoot(source.bindingId)
    if (root === undefined) {
      return `The approved source ${source.bindingId} is no longer granted; review the current plan.`
    }
    for (const { id, digest } of source.digests) {
      // query variants such as ?worker are derived from a file, not files themselves
      if (!id.includes('?')) {
        overlays.push({ id, root, digest })
      }
    }
  }
  return overlays.length > 0 ? overlays : 'The plan has no source files to build.'
}

async function defaultBaseline(
  plan: LocalModuleActivationPlan,
  deps: IsolatedBuildDeps
): Promise<IsolatedBuildBaseline | undefined> {
  const root = plan.sources.length > 0 ? deps.sourceRoot(plan.sources[0].bindingId) : undefined
  if (root === undefined || !deps.installedCommit || !deps.readGitHead) {
    return undefined
  }
  return (await deps.readGitHead(root)) === deps.installedCommit ? { checkout: root } : undefined
}

const PROTECTED_ROOT_FILES = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  '.npmrc'
])

const DEPENDENCY_MANIFESTS = new Set(['package.json', 'pnpm-lock.yaml'])

/** Paths whose contents decide what code the build script or its install step runs. */
function isBuildControlPath(path: string): boolean {
  return (
    PROTECTED_ROOT_FILES.has(path) ||
    path.startsWith('config/') ||
    path.startsWith('scripts/') ||
    path.split('/').includes('node_modules')
  )
}

/**
 * Proves the baseline is exactly the installed commit before anything from it is executed.
 * Returns a refusal with a remedy, or undefined when the baseline is safe to run.
 */
async function verifyBaselineIntegrity(
  baseline: IsolatedBuildBaseline,
  overlays: readonly IsolatedBuildOverlay[],
  deps: IsolatedBuildDeps
): Promise<string | undefined> {
  // dependency manifests may be overlaid: the baseline's own build script applies the dependency policy
  const protectedOverlay = overlays.find(
    (overlay) => isBuildControlPath(overlay.id) && !DEPENDENCY_MANIFESTS.has(overlay.id)
  )
  if (protectedOverlay) {
    return `${protectedOverlay.id} controls how the build runs, so it cannot be overlaid on the isolated route. Land that change in the baseline commit instead.`
  }
  const state = await deps.readBaselineState?.(baseline.checkout)
  if (state === undefined) {
    const verified =
      baseline.digestManifest !== undefined &&
      deps.verifyDigestManifest !== undefined &&
      (await deps.verifyDigestManifest(baseline.checkout, baseline.digestManifest))
    return verified
      ? undefined
      : 'The baseline is not a readable Git checkout and no matching digest manifest verified it. Use a clean Git checkout of the installed release commit.'
  }
  if (deps.installedCommit && state.head !== deps.installedCommit) {
    return 'The baseline is not at the installed release commit. Check out that commit in a separate worktree.'
  }
  const approved = new Set(overlays.map((overlay) => overlay.id))
  const unexpected = state.dirtyPaths.find(
    (path) => !approved.has(path) || isBuildControlPath(path)
  )
  return unexpected === undefined
    ? undefined
    : `The baseline has uncommitted changes (${unexpected}). Commit or discard them, or use a clean worktree of the installed release commit, then run the build again.`
}

function failureReason(lines: readonly string[], result: IsolatedBuildProcessResult): string {
  if (result.timedOut) {
    return 'The isolated build timed out; the installed app was not changed.'
  }
  const marked = lines.findLast((line) => line.startsWith(ERROR_PREFIX))
  const reason = marked
    ? marked.slice(ERROR_PREFIX.length)
    : `The isolated build exited with code ${result.exitCode ?? 'unknown'}.`
  return reason.slice(0, MAX_REASON_LENGTH)
}

/**
 * Executor for the `isolated-build` route. It builds a separate development host from a
 * version-matched baseline plus the approved overlay files and launches it as another process.
 * It never calls `commit`: the installed app's live graph is left exactly as it was.
 */
export function createIsolatedBuildExecutor(deps: IsolatedBuildDeps): ActivationExecutor {
  return async (execution: ActivationExecution) => {
    const { plan } = execution
    if (!execution.isCurrent() || deps.signal?.aborted) {
      return { ok: false, reason: 'The plan changed before the isolated build started.' }
    }
    const overlays = collectOverlays(plan, deps.sourceRoot)
    if (typeof overlays === 'string') {
      return { ok: false, reason: overlays }
    }
    const baseline = await (deps.chooseBaseline ?? ((value) => defaultBaseline(value, deps)))(plan)
    if (!baseline) {
      return {
        ok: false,
        reason:
          'No baseline checkout matches the installed build. Check out the installed release commit in a separate worktree and choose it as the baseline.'
      }
    }
    const script = (deps.scriptPath ?? ((checkout) => join(checkout, BASELINE_SCRIPT)))(
      baseline.checkout
    )
    if (!(deps.fileExists ?? existsSync)(script)) {
      return {
        ok: false,
        reason: `The baseline checkout has no ${BASELINE_SCRIPT}, so it predates isolated builds. Choose a baseline from a release that includes it.`
      }
    }
    const unsafe = await verifyBaselineIntegrity(baseline, overlays, deps)
    if (unsafe) {
      return { ok: false, reason: unsafe }
    }
    const outDir = deps.prepareOutputDir(plan.id)
    const manifestPath = join(outDir, 'overlay.json')
    await deps.writeOverlayManifest(manifestPath, overlays)

    // the plan can go stale while the baseline is chosen and the manifest is written
    if (!execution.isCurrent() || deps.signal?.aborted) {
      return { ok: false, reason: 'The plan changed before the isolated build started.' }
    }

    const lines: string[] = []
    const result = await deps.spawn({
      command: deps.nodePath,
      args: [
        script,
        '--baseline',
        baseline.checkout,
        '--overlay',
        manifestPath,
        '--out',
        outDir,
        '--plan',
        plan.id,
        ...(deps.installedCommit ? ['--installed-commit', deps.installedCommit] : []),
        ...(baseline.digestManifest ? ['--digest-manifest', baseline.digestManifest] : []),
        ...(deps.approvedDependencies?.(plan) ?? []).flatMap((name) => [
          '--approve-dependency',
          name
        ]),
        '--launch'
      ],
      signal: deps.signal ?? new AbortController().signal,
      timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      onLine: (line) => {
        lines.push(line)
        deps.report(line)
      }
    })
    return result.exitCode === 0 && !result.timedOut
      ? { ok: true }
      : { ok: false, reason: failureReason(lines, result) }
  }
}
