import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { LocalModuleActivationPlan } from '../../../shared/local-modules/activation-plan'
import type { ActivationExecution, ActivationExecutor } from '../activation-executors'
import { moduleTarget } from '../activation-planner'
import { createIsolatedBuildExecutor, type IsolatedBuildDeps } from '../isolated-build'
import {
  createDevWebServer,
  type DevWebServerDeps,
  type DevWebServerHandle
} from './dev-web-server'
import { createDevWebSession } from './dev-web-session'

const RECORD_FILE = 'isolated-build.json'
const LAUNCH_FLAG = '--launch'
const WEB_FLAG = '--web'
const DEFAULT_POLL_MS = 1000

const BuildRecordSchema = z.object({
  appPath: z.string().min(1),
  webBundle: z.string().min(1).optional()
})

type BuildRecord = z.infer<typeof BuildRecordSchema>

export type DevWebRouteDeps = {
  isolatedBuild: IsolatedBuildDeps
  hostId: string
  /** Capabilities the chosen host advertises. */
  hostCapabilities: () => readonly string[]
  /** Capabilities the changed web code needs from the host; none when it declares none. */
  requiredCapabilities?: (plan: LocalModuleActivationPlan) => readonly string[]
  /** The host endpoint the page may reach besides itself. */
  hostEndpoint?: string
  /** Overrides where the web bundle is found; defaults to the record's webBundle. */
  locateBundle?: (appPath: string) => Promise<string | undefined>
  /** Reads the build's record file; defaults to isolated-build.json in the output directory. */
  readBuildRecord?: (outDir: string) => Promise<BuildRecord | undefined>
  startServer?: (deps: DevWebServerDeps) => Promise<DevWebServerHandle>
  /** The one-time entry URL for the developer to open in a temporary browser profile. */
  report: (line: string) => void
  /** Aborted when the owner shuts down; stops a running session. */
  signal?: AbortSignal
  pollMs?: number
  now?: () => number
}

async function readRecordFile(outDir: string): Promise<BuildRecord | undefined> {
  try {
    return BuildRecordSchema.parse(JSON.parse(await readFile(join(outDir, RECORD_FILE), 'utf8')))
  } catch {
    return undefined
  }
}

async function bundleIfPresent(candidate: string): Promise<string | undefined> {
  try {
    await readFile(join(candidate, 'index.html'))
    return candidate
  } catch {
    return undefined
  }
}

function touchesWebTarget(execution: ActivationExecution): boolean {
  return execution.groups.some((group) => group.moduleIds.some((id) => moduleTarget(id) === 'web'))
}

/**
 * Wraps the isolated-build route so a plan that changes web-target code is served as a loopback
 * developer web session instead of a launched desktop app. Other plans run the desktop executor
 * unchanged. The session never shares the paired web server and stops when the plan goes stale,
 * the owner aborts, or the session expires.
 */
export function createDevWebRoute(deps: DevWebRouteDeps): ActivationExecutor {
  const desktop = createIsolatedBuildExecutor(deps.isolatedBuild)
  const buildOnly = createIsolatedBuildExecutor({
    ...deps.isolatedBuild,
    spawn: (request) =>
      deps.isolatedBuild.spawn({
        ...request,
        args: [...request.args.filter((arg) => arg !== LAUNCH_FLAG), WEB_FLAG]
      })
  })
  const startServer = deps.startServer ?? createDevWebServer
  const now = deps.now ?? Date.now

  return async (execution) => {
    if (!touchesWebTarget(execution)) {
      return desktop(execution)
    }
    const { plan } = execution
    const decision = createDevWebSession({
      hostId: deps.hostId,
      hostCapabilities: deps.hostCapabilities(),
      requiredCapabilities: deps.requiredCapabilities?.(plan) ?? []
    })
    if (!decision.ok) {
      return { ok: false, reason: decision.reason }
    }

    const built = await buildOnly(execution)
    if (!built.ok) {
      return built
    }
    if (!execution.isCurrent() || deps.signal?.aborted) {
      return { ok: false, reason: 'The plan changed before the web session started.' }
    }

    const record = await (deps.readBuildRecord ?? readRecordFile)(
      deps.isolatedBuild.outputPath(plan.id)
    )
    let bundleDir: string | undefined
    if (record) {
      if (deps.locateBundle) {
        bundleDir = await deps.locateBundle(record.appPath)
      } else if (record.webBundle) {
        bundleDir = await bundleIfPresent(record.webBundle)
      }
    }
    if (bundleDir === undefined) {
      return {
        ok: false,
        reason: 'The isolated build produced no web bundle to serve; nothing was started.'
      }
    }

    const handle = await startServer({
      bundleDir,
      hostPairing: decision.hostPairing,
      hostEndpoint: deps.hostEndpoint,
      planId: plan.id,
      now: deps.now
    })
    watchSession(handle, execution, deps, now)
    deps.report(`developer web session ready: ${handle.entryUrl}`)
    return { ok: true }
  }
}

function watchSession(
  handle: DevWebServerHandle,
  execution: ActivationExecution,
  deps: DevWebRouteDeps,
  now: () => number
): void {
  let finished = false
  const finish = () => {
    if (finished) {
      return
    }
    finished = true
    clearInterval(poll)
    clearTimeout(expiry)
    deps.signal?.removeEventListener('abort', finish)
    void handle.stop()
  }
  const poll = setInterval(() => {
    if (!execution.isCurrent()) {
      finish()
    }
  }, deps.pollMs ?? DEFAULT_POLL_MS)
  const expiry = setTimeout(finish, Math.max(0, handle.session.expiresAt - now()))
  poll.unref()
  expiry.unref()
  deps.signal?.addEventListener('abort', finish, { once: true })
  if (deps.signal?.aborted) {
    finish()
  }
}
