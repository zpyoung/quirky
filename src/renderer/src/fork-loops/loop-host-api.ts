import { translate } from '@/i18n/i18n'
import { callHostRoute, HostRouteUnverifiableError } from '@/runtime/host-route-call'
import { useAppStore } from '@/store'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import { LOOPS_CHANNELS, type IterationDetail, type LoopsApi } from '../../../shared/fork-loops/api'
import {
  LOOPS_HANDOFF_RUNTIME_CAPABILITY,
  LOOPS_REFEREE_RUNTIME_CAPABILITY
} from '../../../shared/fork-loops/capability'
import type { LoopEditPatch, LoopSnapshot } from '../../../shared/fork-loops/loop-types'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '../../../shared/remote-runtime-client-error-classification'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import {
  liveRuntimeHostStatus,
  runtimeHostContactForEntry
} from '../../../shared/runtime-host-contact'
import { loopActionBlockText, loopContactBlock, loopHostContact } from './loop-host'
import { refreshPairedLoops } from './paired-loops-poller'
import { recordPairedLoop } from './paired-loops-store'

/** The loop calls the UI makes, on whichever host runs or will run the loop. */
export type LoopHostApi = Pick<
  LoopsApi,
  | 'create'
  | 'get'
  | 'pause'
  | 'resume'
  | 'stop'
  | 'steer'
  | 'edit'
  | 'queue'
  | 'detach'
  | 'openTab'
  | 'iterations'
>

// each iteration can carry a 16 KiB output tail
const PAIRED_ITERATIONS_LIMIT = 50

function failureText(error: unknown): string {
  const { code, message } = toRemoteRuntimeClientErrorLike(error)
  if (code === 'method_not_found') {
    return loopActionBlockText('host-too-old')
  }
  if (code === 'runtime_environment_changed') {
    return translate(
      'fork.loops.host.changed',
      'This host changed before Quirky could send this. Check the loop, then try again.'
    )
  }
  if (
    error instanceof HostRouteUnverifiableError ||
    isRecoverableRemoteRuntimeConnectionError({ code, message })
  ) {
    return translate(
      'fork.loops.host.noAnswer',
      "Quirky lost contact before the host answered. It won't send this again."
    )
  }
  return message
}

/** Refuses with a reason a person can act on; an older host would only call the key invalid. */
function requireSettingsSupport(
  environmentId: string,
  settings: Pick<LoopEditPatch, 'handoff' | 'referee'>
): void {
  const entry = useAppStore.getState().runtimeStatusByEnvironmentId.get(environmentId)
  const status = liveRuntimeHostStatus(runtimeHostContactForEntry(entry))
  if (!status) {
    return
  }
  if (
    settings.handoff !== undefined &&
    !status.capabilities?.includes(LOOPS_HANDOFF_RUNTIME_CAPABILITY)
  ) {
    throw new Error(
      translate(
        'fork.loops.handoff.unsupportedHost',
        'This host is too old to choose what new iterations inherit. Update Quirky there, or follow the session setting.'
      )
    )
  }
  if (
    settings.referee !== undefined &&
    !status.capabilities?.includes(LOOPS_REFEREE_RUNTIME_CAPABILITY)
  ) {
    throw new Error(
      translate(
        'fork.loops.referee.unsupportedHost',
        'This host is too old to give progress advice. Update Quirky there, or use only the loop’s limits.'
      )
    )
  }
}

/** Sends once to a host that is live now; refused if its process is replaced before it arrives. */
async function callPairedHost<TResult>(
  environmentId: string,
  method: string,
  params: Record<string, unknown>
): Promise<TResult> {
  const entry = useAppStore.getState().runtimeStatusByEnvironmentId.get(environmentId)
  const blocked = loopContactBlock(loopHostContact(entry))
  if (blocked) {
    throw new Error(loopActionBlockText(blocked))
  }
  try {
    return await callHostRoute<TResult>(
      { target: { kind: 'environment', environmentId }, at: LOCAL_EXECUTION_HOST_ID },
      method,
      params,
      {
        expectedEnvironmentRuntimeId: liveRuntimeHostStatus(runtimeHostContactForEntry(entry))
          ?.runtimeId
      }
    )
  } catch (error) {
    throw new Error(failureText(error), { cause: error })
  }
}

function pairedLoopHostApi(environmentId: string): LoopHostApi {
  const act = async (method: string, params: Record<string, unknown>): Promise<LoopSnapshot> => {
    try {
      const loop = await callPairedHost<LoopSnapshot>(environmentId, method, params)
      recordPairedLoop(environmentId, loop)
      return loop
    } finally {
      // also after a failure: the host may have acted without its answer arriving
      refreshPairedLoops(environmentId)
    }
  }
  return {
    create: async (input) => {
      requireSettingsSupport(environmentId, input.config)
      return act(LOOPS_CHANNELS.create, input)
    },
    get: (loopId) => callPairedHost<LoopSnapshot>(environmentId, LOOPS_CHANNELS.get, { loopId }),
    pause: (loopId, mode) => act(LOOPS_CHANNELS.pause, { loopId, mode }),
    resume: (loopId, opts) => act(LOOPS_CHANNELS.resume, { loopId, ...opts }),
    stop: (loopId, mode) => act(LOOPS_CHANNELS.stop, { loopId, mode }),
    steer: (loopId, text) => act(LOOPS_CHANNELS.steer, { loopId, text }),
    edit: async (loopId, patch) => {
      requireSettingsSupport(environmentId, patch)
      return act(LOOPS_CHANNELS.edit, { loopId, patch })
    },
    queue: (loopId, op) => act(LOOPS_CHANNELS.queue, { loopId, op }),
    detach: (loopId) => act(LOOPS_CHANNELS.detach, { loopId }),
    openTab: (loopId) => act(LOOPS_CHANNELS.openTab, { loopId }),
    iterations: (loopId, opts) =>
      callPairedHost<IterationDetail[]>(environmentId, LOOPS_CHANNELS.iterations, {
        loopId,
        limit: PAIRED_ITERATIONS_LIMIT,
        ...opts
      })
  }
}

export function loopHostApi(target: RuntimeClientTarget): LoopHostApi {
  return target.kind === 'local' ? window.api.loops : pairedLoopHostApi(target.environmentId)
}

/** Runs one action on the loop's host and applies the result to that host's loops only. */
export async function runLoopAction(
  target: RuntimeClientTarget | null,
  call: (api: LoopHostApi) => Promise<LoopSnapshot>
): Promise<void> {
  if (!target) {
    throw new Error(loopActionBlockText('owner-ambiguous'))
  }
  const loop = await call(loopHostApi(target))
  if (target.kind === 'local') {
    useAppStore.getState().applyLoopSnapshot(loop)
  }
}
