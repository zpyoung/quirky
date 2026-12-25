import type {
  LoopCheckpointList,
  LoopExternalEffect,
  LoopRestorePreview,
  LoopRestoreRecord
} from './loop-checkpoint'

/** Served only by hosts with `LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY`. */
export const LOOP_CHECKPOINT_CHANNELS = {
  list: 'loops:checkpoints',
  preview: 'loops:previewRestore',
  apply: 'loops:applyRestore',
  export: 'loops:exportCheckpoint',
  keepCurrent: 'loops:keepCurrent',
  recordEffect: 'loops:recordEffect'
} as const

/** The files a person picked from a preview, and proof of which preview that was. */
export type LoopRestoreSelection = {
  checkpoint: number
  token: string
  paths: string[]
  /** Also write files the loop does not own, which the preview names and explains. */
  includeNotOwned?: boolean
}

/** A checkpoint copied into a folder of its own; `missing` names outputs with no saved copy. */
export type LoopCheckpointExport = { path: string; missing: string[] }

export type LoopCheckpointResults = {
  list: LoopCheckpointList
  preview: LoopRestorePreview
  apply: LoopRestoreRecord
  export: LoopCheckpointExport
  keepCurrent: LoopCheckpointList
  recordEffect: LoopExternalEffect
}
