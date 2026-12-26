import { translate } from '@/i18n/i18n'
import { callHostRoute, HostRouteUnverifiableError } from '@/runtime/host-route-call'
import { useAppStore } from '@/store'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import { LOOPS_CHANNELS, type IterationDetail, type LoopsApi } from '../../../shared/fork-loops/api'
import {
  ADAPTIVE_LOOP_CHANNELS,
  type AdaptiveLoopApi
} from '../../../shared/fork-loops/adaptive-loop-api'
import {
  LOOPS_AGENTS_RUNTIME_CAPABILITY,
  LOOPS_ATTEMPTS_RUNTIME_CAPABILITY,
  LOOPS_BUDGET_RUNTIME_CAPABILITY,
  LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY,
  LOOPS_DECISIONS_RUNTIME_CAPABILITY,
  LOOPS_HANDOFF_RUNTIME_CAPABILITY,
  LOOPS_OBJECTIVE_DRAFT_RUNTIME_CAPABILITY,
  LOOPS_RACES_RUNTIME_CAPABILITY,
  LOOPS_REFEREE_RUNTIME_CAPABILITY,
  LOOPS_TRADEOFFS_RUNTIME_CAPABILITY
} from '../../../shared/fork-loops/capability'
import { LOOP_AGENT_CHANNELS, type LoopAgentApi } from '../../../shared/fork-loops/loop-agent-api'
import {
  LOOP_CHECKPOINT_CHANNELS,
  type LoopCheckpointApi
} from '../../../shared/fork-loops/loop-checkpoint-api'
import type { LoopRevisions } from '../../../shared/fork-loops/loop-owner-decision'
import {
  missingLoopSettingCapability,
  type LoopSettingsByCapability
} from '../../../shared/fork-loops/loop-config-capabilities'
import { LOOP_RACE_CHANNELS, type LoopRaceApi } from '../../../shared/fork-loops/loop-race-api'
import type { LoopSnapshot } from '../../../shared/fork-loops/loop-types'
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
> &
  AdaptiveLoopApi &
  LoopCheckpointApi &
  LoopAgentApi &
  LoopRaceApi

// each iteration can carry a 16 KiB output tail
const PAIRED_ITERATIONS_LIMIT = 50
// a little longer than the host gives its model call
const DRAFT_TIMEOUT_MS = 130_000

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

/** Why a host with `capabilities` can't take `settings`; an older host would only call a key invalid. */
function settingsBlockText(
  settings: LoopSettingsByCapability,
  capabilities: readonly string[]
): string | null {
  const missing = missingLoopSettingCapability(settings, capabilities)
  if (missing === null) {
    return null
  }
  if (missing === LOOPS_HANDOFF_RUNTIME_CAPABILITY) {
    return translate(
      'fork.loops.handoff.unsupportedHost',
      'This host is too old to choose what new iterations inherit. Update Quirky there, or follow the session setting.'
    )
  }
  if (missing === LOOPS_REFEREE_RUNTIME_CAPABILITY) {
    return translate(
      'fork.loops.referee.unsupportedHost',
      'This host is too old to give progress advice. Update Quirky there, or use only the loop’s limits.'
    )
  }
  return loopActionBlockText('host-too-old')
}

/** Sends once to a host that is live now; refused if its process is replaced before it arrives. */
async function callPairedHost<TResult>(
  environmentId: string,
  method: string,
  params: Record<string, unknown>,
  /** Says what the host lacks for the request, so it's never sent to be dropped. */
  blockText: (capabilities: readonly string[]) => string | null = () => null,
  timeoutMs?: number
): Promise<TResult> {
  const entry = useAppStore.getState().runtimeStatusByEnvironmentId.get(environmentId)
  const blocked = loopContactBlock(loopHostContact(entry))
  if (blocked) {
    throw new Error(loopActionBlockText(blocked))
  }
  const status = liveRuntimeHostStatus(runtimeHostContactForEntry(entry))
  const unsupported = blockText(status?.capabilities ?? [])
  if (unsupported !== null) {
    throw new Error(unsupported)
  }
  try {
    return await callHostRoute<TResult>(
      { target: { kind: 'environment', environmentId }, at: LOCAL_EXECUTION_HOST_ID },
      method,
      params,
      {
        expectedEnvironmentRuntimeId: status?.runtimeId,
        ...(timeoutMs === undefined ? {} : { timeoutMs })
      }
    )
  } catch (error) {
    throw new Error(failureText(error), { cause: error })
  }
}

function pairedLoopHostApi(environmentId: string): LoopHostApi {
  const act = async (
    method: string,
    params: Record<string, unknown>,
    blockText?: (capabilities: readonly string[]) => string | null
  ): Promise<LoopSnapshot> => {
    try {
      const loop = await callPairedHost<LoopSnapshot>(environmentId, method, params, blockText)
      recordPairedLoop(environmentId, loop)
      return loop
    } finally {
      // also after a failure: the host may have acted without its answer arriving
      refreshPairedLoops(environmentId)
    }
  }
  const actAndRefresh = async <TResult>(
    method: string,
    params: Record<string, unknown>,
    capability: string
  ): Promise<TResult> => {
    try {
      return await callPairedHost<TResult>(environmentId, method, params, supports(capability))
    } finally {
      refreshPairedLoops(environmentId)
    }
  }
  const supports =
    (capability: string) =>
    (capabilities: readonly string[]): string | null =>
      capabilities.includes(capability) ? null : loopActionBlockText('host-too-old')
  const acceptsSettings =
    (settings: LoopSettingsByCapability) =>
    (capabilities: readonly string[]): string | null =>
      settingsBlockText(settings, capabilities)
  return {
    create: (input) => act(LOOPS_CHANNELS.create, input, acceptsSettings(input.config)),
    get: (loopId) => callPairedHost<LoopSnapshot>(environmentId, LOOPS_CHANNELS.get, { loopId }),
    pause: (loopId, mode) => act(LOOPS_CHANNELS.pause, { loopId, mode }),
    resume: (loopId, opts) => act(LOOPS_CHANNELS.resume, { loopId, ...opts }),
    stop: (loopId, mode, opts) => act(LOOPS_CHANNELS.stop, { loopId, mode, ...opts }),
    steer: (loopId, text) => act(LOOPS_CHANNELS.steer, { loopId, text }),
    edit: (loopId, patch, opts) =>
      act(LOOPS_CHANNELS.edit, { loopId, patch, ...opts }, acceptsSettings(patch)),
    queue: (loopId, op) => act(LOOPS_CHANNELS.queue, { loopId, op }),
    detach: (loopId) => act(LOOPS_CHANNELS.detach, { loopId }),
    openTab: (loopId) => act(LOOPS_CHANNELS.openTab, { loopId }),
    iterations: (loopId, opts) =>
      callPairedHost<IterationDetail[]>(environmentId, LOOPS_CHANNELS.iterations, {
        loopId,
        limit: PAIRED_ITERATIONS_LIMIT,
        ...opts
      }),
    budget: (loopId) =>
      callPairedHost(
        environmentId,
        ADAPTIVE_LOOP_CHANNELS.budget,
        { loopId },
        supports(LOOPS_BUDGET_RUNTIME_CAPABILITY)
      ),
    acceptUnmeasured: (params) =>
      act(
        ADAPTIVE_LOOP_CHANNELS.acceptUnmeasured,
        params,
        supports(LOOPS_BUDGET_RUNTIME_CAPABILITY)
      ),
    attempts: (loopId, opts) =>
      callPairedHost(
        environmentId,
        ADAPTIVE_LOOP_CHANNELS.attempts,
        { loopId, ...opts },
        supports(LOOPS_ATTEMPTS_RUNTIME_CAPABILITY)
      ),
    decide: (params) =>
      act(ADAPTIVE_LOOP_CHANNELS.decide, params, supports(LOOPS_DECISIONS_RUNTIME_CAPABILITY)),
    draftObjective: (params) =>
      callPairedHost(
        environmentId,
        ADAPTIVE_LOOP_CHANNELS.draftObjective,
        params,
        supports(LOOPS_OBJECTIVE_DRAFT_RUNTIME_CAPABILITY),
        DRAFT_TIMEOUT_MS
      ),
    checkpoints: (loopId) =>
      callPairedHost(
        environmentId,
        LOOP_CHECKPOINT_CHANNELS.list,
        { loopId },
        supports(LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY)
      ),
    chooseCheckpoint: (loopId, checkpoint) =>
      actAndRefresh(
        LOOP_CHECKPOINT_CHANNELS.choose,
        { loopId, checkpoint },
        LOOPS_TRADEOFFS_RUNTIME_CAPABILITY
      ),
    previewRestore: (loopId, checkpoint) =>
      callPairedHost(
        environmentId,
        LOOP_CHECKPOINT_CHANNELS.preview,
        { loopId, checkpoint },
        supports(LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY)
      ),
    applyRestore: (loopId, selection) =>
      actAndRefresh(
        LOOP_CHECKPOINT_CHANNELS.apply,
        { loopId, ...selection },
        LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY
      ),
    exportCheckpoint: (loopId, checkpoint) =>
      callPairedHost(
        environmentId,
        LOOP_CHECKPOINT_CHANNELS.export,
        { loopId, checkpoint },
        supports(LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY)
      ),
    agents: (loopId) =>
      callPairedHost(
        environmentId,
        LOOP_AGENT_CHANNELS.agents,
        { loopId },
        supports(LOOPS_AGENTS_RUNTIME_CAPABILITY)
      ),
    dismissFinding: (params) =>
      actAndRefresh(LOOP_AGENT_CHANNELS.dismissFinding, params, LOOPS_AGENTS_RUNTIME_CAPABILITY),
    races: (loopId, opts) =>
      callPairedHost(
        environmentId,
        LOOP_RACE_CHANNELS.races,
        { loopId, ...opts },
        supports(LOOPS_RACES_RUNTIME_CAPABILITY)
      ),
    startRace: (params) =>
      actAndRefresh(LOOP_RACE_CHANNELS.startRace, params, LOOPS_RACES_RUNTIME_CAPABILITY),
    answerRace: (params) =>
      actAndRefresh(LOOP_RACE_CHANNELS.answerRace, params, LOOPS_RACES_RUNTIME_CAPABILITY)
  }
}

/**
 * The revision the user acted on, as the optional last argument of a call. Empty for a host that
 * doesn't check it, whose strict request schema would refuse the extra field.
 */
export function withRevision(
  revisions: LoopRevisions | undefined,
  counter: keyof LoopRevisions,
  capabilities: readonly string[] | null,
  options?: { addIterations: number },
  /** What a host that checks the revision of this call publishes. */
  capability: string = LOOPS_DECISIONS_RUNTIME_CAPABILITY
): [] | [{ addIterations?: number; expectedRevision?: number }] {
  const revision = capabilities?.includes(capability) ? revisions?.[counter] : undefined
  if (revision === undefined) {
    return options ? [options] : []
  }
  return [{ ...options, expectedRevision: revision }]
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
