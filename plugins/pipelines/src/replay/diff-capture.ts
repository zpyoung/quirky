import { gunzipSync } from 'node:zlib'
import type { ExecutionSnapshotRunResult } from '@quirky/plugin-sdk'
import type { PipelineRunStore } from '../engine/run-store'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { scopeGateExecution } from '../gates/scoped-gate-execution'
import { sha256Hex } from '../store/pipelines-db'
import { MAX_ARTIFACT_BYTES, type DiffSource } from './artifact-store'

// The host keeps the last 32 KiB of output, and base64 grows this by a third.
const CHUNK_BYTES = 21_000
const MAX_TRIES = 5
const TIMEOUT_SECONDS = 30
const DIFFS_PER_TICK = 4

const WORTH_RETRYING: Record<string, true> = {
  peer_offline: true,
  snapshot_failed: true,
  cancelled: true
}

type DiffOutcome =
  | { state: 'read'; body: string }
  | { state: 'retry' }
  | { state: 'unavailable'; reason: string }

/** Both commits are object IDs from the run's records, so nothing here needs quoting. */
function diffChunkCommand({ from, head }: DiffSource, offset: number): string {
  return [
    'd=$(mktemp) || exit 1',
    `trap 'rm -f "$d" "$d.gz"' EXIT`,
    `git --no-pager -c diff.noprefix=false -c diff.mnemonicPrefix=false diff --no-color --no-ext-diff --no-textconv --binary ${from} ${head} -- > "$d" || exit 1`,
    // Each part costs the host a fresh checkout, so the diff is packed into as few as possible.
    'gzip -nc "$d" > "$d.gz" || exit 1',
    'printf "bytes %d %d\\n" $(wc -c < "$d") $(wc -c < "$d.gz")',
    `tail -c +${offset + 1} "$d.gz" | head -c ${CHUNK_BYTES} | base64 | tr -d "\\n"`,
    'printf "\\nend\\n"'
  ].join('\n')
}

/** A cut or failed read has no closing line, so part of a diff never passes for all of it. */
function parseChunk(result: Extract<ExecutionSnapshotRunResult, { status: 'completed' }>) {
  const match =
    result.exitCode === 0
      ? /^bytes (\d+) (\d+)\n([A-Za-z0-9+/=]*)\nend\n$/.exec(result.stdout)
      : null
  return match
    ? {
        size: Number(match[1]),
        total: Number(match[2]),
        bytes: Buffer.from(match[3] ?? '', 'base64')
      }
    : null
}

async function readDiff(
  ports: GateExecutionPorts,
  projectKey: string,
  diff: { id: string; tries: number; source: DiffSource }
): Promise<DiffOutcome> {
  const chunks: Buffer[] = []
  let read = 0
  let total = 0
  do {
    const result = await ports.runSnapshot({
      operationId: `diff_${sha256Hex(JSON.stringify([diff.id, diff.tries, read])).slice(0, 32)}`,
      projectKey,
      workspaceId: diff.source.workspaceId,
      hostId: diff.source.hostId,
      baseRef: diff.source.head,
      command: diffChunkCommand(diff.source, read),
      timeoutSeconds: TIMEOUT_SECONDS
    })
    if (result.status === 'unavailable') {
      return Object.hasOwn(WORTH_RETRYING, result.reason)
        ? { state: 'retry' }
        : { state: 'unavailable', reason: result.reason }
    }
    const chunk = parseChunk(result)
    if (!chunk || (chunk.bytes.length === 0 && chunk.total > read)) {
      return { state: 'retry' }
    }
    total = chunk.total
    if (chunk.size > MAX_ARTIFACT_BYTES) {
      return { state: 'unavailable', reason: 'too_large' }
    }
    chunks.push(chunk.bytes)
    read += chunk.bytes.length
  } while (read < total)
  const bytes = gunzipSync(Buffer.concat(chunks), { maxOutputLength: MAX_ARTIFACT_BYTES })
  const body = bytes.toString('utf8')
  return Buffer.from(body, 'utf8').equals(bytes)
    ? { state: 'read', body }
    : { state: 'unavailable', reason: 'not_text' }
}

/**
 * Reads the diffs that hand-overs asked for. It works on commits, not on the workspace's files,
 * so reading them later gives the same text and never delays or changes a gate.
 */
export async function readWaitingDiffs(
  projectKey: string,
  deps: { runs: PipelineRunStore; gates: GateExecutionPorts },
  deadline: number
): Promise<void> {
  const { artifacts } = deps.runs.replay
  for (const diff of artifacts.waitingDiffs(projectKey, DIFFS_PER_TICK)) {
    if (Date.now() >= deadline) {
      return
    }
    const run = deps.runs.getRun(projectKey, diff.runId)
    if (!run || !artifacts.keepsContent(projectKey)) {
      artifacts.finishDiff(projectKey, diff.id, { state: 'unavailable', reason: 'not_captured' })
      continue
    }
    // Without the run's lease the host only allows this project's own workspaces, so no other
    // project's code is kept here or stays readable after its access ends.
    const ports = scopeGateExecution({ ...run, lease: null }, deps.gates)
    const outcome = await readDiff(ports, projectKey, diff).catch((error: unknown): DiffOutcome => {
      console.error('Could not read a pipeline diff', diff.runId, error)
      return { state: 'retry' }
    })
    artifacts.finishDiff(
      projectKey,
      diff.id,
      outcome.state === 'retry' && diff.tries + 1 >= MAX_TRIES
        ? { state: 'unavailable', reason: 'diff_unreadable' }
        : outcome
    )
  }
}
