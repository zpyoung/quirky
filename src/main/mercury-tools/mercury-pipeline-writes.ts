// The pipeline write boundary: each change is applied by PipelineStore with its revision checked
// in the store's queue, journals a rollback that puts the files back, and can tell after a stop
// whether its write already landed.

import type { PipelineRevisionWrite, PipelineSnapshot } from '../fork-workstreams/pipeline-store'
import {
  pipelineChangeSchema,
  type MercuryPipelinePort,
  type PipelineChange
} from './mercury-pipeline-port'
import type {
  MercuryApplyResult,
  MercuryProposalTarget,
  MercuryRecovery
} from './mercury-tool-contract'

export async function applyPipelineChange(
  port: MercuryPipelinePort,
  freshDiff: (id: string, change: PipelineChange) => Promise<string[]>,
  proposalTarget: MercuryProposalTarget,
  baseRevision: string,
  payload: Record<string, unknown>
): Promise<MercuryApplyResult> {
  const parsed = pipelineChangeSchema.safeParse(payload)
  if (proposalTarget.kind !== 'pipeline' || !parsed.success) {
    return { state: 'refused', reason: 'The proposed change no longer validates.' }
  }
  const id = proposalTarget.id
  const change = parsed.data
  const before = await port.store.snapshot(id)
  const replaced =
    change.action === 'write' || change.replacement === null
      ? null
      : await port.store.snapshot(change.replacement.id)
  let written: PipelineRevisionWrite
  try {
    written =
      change.action === 'write'
        ? await port.store.writeAt(id, baseRevision, change.rawYaml)
        : change.action === 'archive'
          ? await port.store.archiveAt(id, baseRevision, change.replacement)
          : await port.store.unarchiveAt(id, baseRevision, change.replacement)
  } catch (error) {
    return { state: 'refused', reason: error instanceof Error ? error.message : String(error) }
  }
  if (written.state === 'stale') {
    const fresh = await freshDiff(id, change).catch(() => [])
    return { state: 'stale', revision: written.revision, freshDiff: fresh }
  }
  return {
    state: 'applied',
    revision: written.revision,
    rollback: rollbackOf(before, change, replaced)
  }
}

/** The change that puts the pipeline, and any replacement it edited, back as they were. */
function rollbackOf(
  before: PipelineSnapshot,
  change: PipelineChange,
  replaced: PipelineSnapshot | null
): Record<string, unknown> {
  const replacement =
    replaced === null || replaced.rawYaml === null
      ? null
      : { id: replaced.id, revision: replaced.revision, rawYaml: replaced.rawYaml }
  if (change.action === 'write') {
    return before.rawYaml === null
      ? { action: 'archive', replacement: null }
      : { action: 'write', rawYaml: before.rawYaml, before: change.rawYaml }
  }
  return change.action === 'archive'
    ? { action: 'unarchive', replacement }
    : { action: 'archive', replacement }
}

export async function recoverPipelineChange(
  port: MercuryPipelinePort,
  proposalTarget: MercuryProposalTarget,
  baseRevision: string,
  payload: Record<string, unknown>
): Promise<MercuryRecovery> {
  const change = pipelineChangeSchema.safeParse(payload)
  if (!change.success) {
    return { state: 'unknown', reason: 'The proposed change no longer validates.' }
  }
  const snapshot = await port.store.snapshot(proposalTarget.id)
  if (snapshot.revision === baseRevision) {
    return { state: 'not_applied' }
  }
  const done =
    change.data.action === 'write'
      ? snapshot.rawYaml === change.data.rawYaml
      : change.data.action === 'archive'
        ? snapshot.rawYaml === null && snapshot.archivedYaml !== null
        : snapshot.rawYaml !== null && snapshot.archivedYaml === null
  const rollback: Record<string, unknown> | null =
    change.data.action === 'write'
      ? change.data.before === null
        ? { action: 'archive', replacement: null }
        : { action: 'write', rawYaml: change.data.before, before: change.data.rawYaml }
      : change.data.replacement !== null
        ? null
        : { action: change.data.action === 'archive' ? 'unarchive' : 'archive', replacement: null }
  if (!done || rollback === null) {
    return { state: 'unknown', reason: 'Quirky stopped while writing this; read the pipeline.' }
  }
  return { state: 'applied', result: { state: 'applied', revision: snapshot.revision, rollback } }
}
