import { ipcRenderer } from 'electron'
import { callOwnRuntime as call } from '../api/own-runtime-call'
import {
  ADAPTIVE_LOOP_CHANNELS,
  type AdaptiveLoopApi
} from '../../shared/fork-loops/adaptive-loop-api'
import { LOOPS_CHANGED_CHANNEL, LOOPS_CHANNELS, type LoopsApi } from '../../shared/fork-loops/api'
import { LOOP_AGENT_CHANNELS, type LoopAgentApi } from '../../shared/fork-loops/loop-agent-api'
import {
  LOOP_CHECKPOINT_CHANNELS,
  type LoopCheckpointApi
} from '../../shared/fork-loops/loop-checkpoint-api'
import { LOOP_RACE_CHANNELS, type LoopRaceApi } from '../../shared/fork-loops/loop-race-api'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'

export function buildForkLoopsApi(): LoopsApi &
  AdaptiveLoopApi &
  LoopCheckpointApi &
  LoopAgentApi &
  LoopRaceApi {
  return {
    create: (input) => call(LOOPS_CHANNELS.create, input),
    list: (filter) => call(LOOPS_CHANNELS.list, filter ?? {}),
    get: (loopId) => call(LOOPS_CHANNELS.get, { loopId }),
    pause: (loopId, mode) => call(LOOPS_CHANNELS.pause, { loopId, mode }),
    resume: (loopId, opts) => call(LOOPS_CHANNELS.resume, { loopId, ...opts }),
    stop: (loopId, mode, opts) => call(LOOPS_CHANNELS.stop, { loopId, mode, ...opts }),
    steer: (loopId, text) => call(LOOPS_CHANNELS.steer, { loopId, text }),
    edit: (loopId, patch, opts) => call(LOOPS_CHANNELS.edit, { loopId, patch, ...opts }),
    queue: (loopId, op) => call(LOOPS_CHANNELS.queue, { loopId, op }),
    bindTab: (loopId, tab) => call(LOOPS_CHANNELS.bindTab, { loopId, ...tab }),
    detach: (loopId) => call(LOOPS_CHANNELS.detach, { loopId }),
    openTab: (loopId) => call(LOOPS_CHANNELS.openTab, { loopId }),
    iterations: (loopId, opts) => call(LOOPS_CHANNELS.iterations, { loopId, ...opts }),
    budget: (loopId) => call(ADAPTIVE_LOOP_CHANNELS.budget, { loopId }),
    acceptUnmeasured: (params) => call(ADAPTIVE_LOOP_CHANNELS.acceptUnmeasured, params),
    attempts: (loopId, opts) => call(ADAPTIVE_LOOP_CHANNELS.attempts, { loopId, ...opts }),
    decide: (params) => call(ADAPTIVE_LOOP_CHANNELS.decide, params),
    draftObjective: (params) => call(ADAPTIVE_LOOP_CHANNELS.draftObjective, params),
    checkpoints: (loopId) => call(LOOP_CHECKPOINT_CHANNELS.list, { loopId }),
    chooseCheckpoint: (loopId, checkpoint) =>
      call(LOOP_CHECKPOINT_CHANNELS.choose, { loopId, checkpoint }),
    previewRestore: (loopId, checkpoint) =>
      call(LOOP_CHECKPOINT_CHANNELS.preview, { loopId, checkpoint }),
    applyRestore: (loopId, selection) =>
      call(LOOP_CHECKPOINT_CHANNELS.apply, { loopId, ...selection }),
    exportCheckpoint: (loopId, checkpoint) =>
      call(LOOP_CHECKPOINT_CHANNELS.export, { loopId, checkpoint }),
    agents: (loopId) => call(LOOP_AGENT_CHANNELS.agents, { loopId }),
    dismissFinding: (params) => call(LOOP_AGENT_CHANNELS.dismissFinding, params),
    races: (loopId, opts) => call(LOOP_RACE_CHANNELS.races, { loopId, ...opts }),
    startRace: (params) => call(LOOP_RACE_CHANNELS.startRace, params),
    answerRace: (params) => call(LOOP_RACE_CHANNELS.answerRace, params),
    onChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, snapshot: LoopSnapshot): void =>
        listener(snapshot)
      ipcRenderer.on(LOOPS_CHANGED_CHANNEL, handler)
      return () => ipcRenderer.removeListener(LOOPS_CHANGED_CHANNEL, handler)
    }
  }
}
