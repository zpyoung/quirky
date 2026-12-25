import type { EvaluationCase } from '../dataset/evaluation-case'
import { HARMLESS_REFACTORS } from './harmless-refactors'
import { IPC_SENDER_GUARD } from './ipc-sender-guard'
import { LISTENER_FAILURE } from './listener-failure'
import { PLUGIN_LIST_RETRY } from './plugin-list-retry-case'

/** For comparisons that ask whether behaviour records help. Every expected change is listed. */
export const BEHAVIOR_CASES: readonly EvaluationCase[] = [
  ...PLUGIN_LIST_RETRY,
  ...LISTENER_FAILURE,
  ...IPC_SENDER_GUARD,
  ...HARMLESS_REFACTORS
]
