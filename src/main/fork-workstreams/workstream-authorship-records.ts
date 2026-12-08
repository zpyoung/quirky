import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type {
  AuthorRecord,
  ModelFamily,
  StageSessionBinding
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { gitExecFileAsync } from '../git/runner'

function parseTimestampMs(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) {
    return null
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

export function isPreTrackingSession(
  workstream: Workstream,
  startedAt: number | string | null | undefined
): boolean {
  const trackedMs = parseTimestampMs(workstream.authorshipTrackedSince ?? null)
  const startedMs = parseTimestampMs(startedAt)
  return trackedMs !== null && startedMs !== null && startedMs < trackedMs
}

export function stageBindings(workstream: Workstream): StageSessionBinding[] {
  const stages = workstream.pipelineRun?.stages
  if (!stages) {
    return []
  }
  return Object.values(stages).flatMap((stage) => stage.sessions)
}

function isFailSafeBindingAuthor(workstream: Workstream, binding: StageSessionBinding): boolean {
  if (binding.taintedAsAuthor || binding.surface === 'terminal') {
    return true
  }
  return binding.memberKey !== null && isPreTrackingSession(workstream, binding.startedAt)
}

/** True when `sessionId` counts as an author of any member of `workstream`. */
export function isAuthor(workstream: Workstream, sessionId: string): boolean {
  for (const records of Object.values(workstream.authorship ?? {})) {
    if (records.some((record) => record.sessionId === sessionId)) {
      return true
    }
  }
  return stageBindings(workstream).some(
    (binding) => binding.sessionId === sessionId && isFailSafeBindingAuthor(workstream, binding)
  )
}

/** Deduplicated model families of every author recorded for `memberKeys` on `workstream`. */
export function authorFamilies(
  workstream: Workstream,
  memberKeys: readonly string[]
): ModelFamily[] {
  const memberSet = new Set(memberKeys)
  const families = new Set<ModelFamily>()
  for (const memberKey of memberKeys) {
    for (const record of workstream.authorship?.[memberKey] ?? []) {
      families.add(record.family ?? 'unknown')
    }
  }
  for (const binding of stageBindings(workstream)) {
    if (
      binding.memberKey !== null &&
      memberSet.has(binding.memberKey) &&
      isFailSafeBindingAuthor(workstream, binding)
    ) {
      families.add(binding.family ?? 'unknown')
    }
  }
  return [...families]
}

export function inferModelFamily(
  agent: string | undefined,
  model: string | null | undefined
): ModelFamily {
  const normalizedModel = model?.trim().toLowerCase() ?? ''
  if (normalizedModel) {
    if (
      normalizedModel.startsWith('claude-') ||
      normalizedModel.includes('opus') ||
      normalizedModel.includes('sonnet') ||
      normalizedModel.includes('haiku')
    ) {
      return 'claude'
    }
    if (
      normalizedModel.startsWith('gpt-') ||
      /^o[134](?:$|-)/.test(normalizedModel) ||
      normalizedModel.startsWith('codex')
    ) {
      return 'openai'
    }
    if (normalizedModel.startsWith('gemini-') || normalizedModel === 'gemini') {
      return 'gemini'
    }
    if (normalizedModel.startsWith('grok-') || normalizedModel === 'grok') {
      return 'grok'
    }
    if (normalizedModel.startsWith('deepseek')) {
      return 'deepseek'
    }
    if (normalizedModel.startsWith('qwen')) {
      return 'qwen'
    }
    if (normalizedModel.startsWith('mistral')) {
      return 'mistral'
    }
    if (normalizedModel.startsWith('kimi')) {
      return 'kimi'
    }
  }
  const normalizedAgent = agent?.trim().toLowerCase() ?? ''
  if (normalizedAgent === 'claude') {
    return 'claude'
  }
  if (normalizedAgent === 'codex') {
    return 'openai'
  }
  if (normalizedAgent === 'gemini') {
    return 'gemini'
  }
  if (normalizedAgent === 'grok') {
    return 'grok'
  }
  return 'unknown'
}

export async function defaultTreeFingerprint(directory: string): Promise<string | null> {
  try {
    const { stdout: statusOut } = await gitExecFileAsync(
      ['status', '--porcelain=v1', '--untracked-files=all'],
      { cwd: directory }
    )
    const head = await gitExecFileAsync(['rev-parse', 'HEAD'], { cwd: directory })
      .then((res) => res.stdout.trim())
      .catch(() => 'unborn')
    const statusHash = createHash('sha256').update(statusOut).digest('hex')
    return `${head}:${statusHash}`
  } catch {
    return null
  }
}

function isInsidePath(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

export function upsertAuthorInDraft(
  draft: Workstream,
  memberKey: string,
  entry: AuthorRecord
): boolean {
  let changed = false
  const authorship = draft.authorship ?? {}
  const existingList = authorship[memberKey] ?? []
  const index = existingList.findIndex((candidate) => candidate.sessionId === entry.sessionId)
  if (index === -1) {
    draft.authorship = {
      ...authorship,
      [memberKey]: [...existingList, entry]
    }
    changed = true
  } else {
    const existing = existingList[index]!
    if (!existing.attributed && entry.attributed) {
      const updated = [...existingList]
      updated[index] = { ...existing, attributed: true, recordedAt: entry.recordedAt }
      draft.authorship = { ...authorship, [memberKey]: updated }
      changed = true
    }
  }
  if (draft.pipelineRun) {
    for (const stage of Object.values(draft.pipelineRun.stages)) {
      for (const binding of stage.sessions) {
        if (
          binding.sessionId === entry.sessionId &&
          binding.role === 'check' &&
          !binding.taintedAsAuthor
        ) {
          binding.taintedAsAuthor = true
          changed = true
        }
      }
    }
  }
  return changed
}

export function needsAuthorUpsert(
  workstream: Workstream,
  memberKeys: readonly string[],
  sessionId: string,
  attributed: boolean
): boolean {
  for (const memberKey of memberKeys) {
    const existing = workstream.authorship?.[memberKey]?.find(
      (candidate) => candidate.sessionId === sessionId
    )
    if (!existing || (!existing.attributed && attributed)) {
      return true
    }
  }
  return stageBindings(workstream).some(
    (binding) =>
      binding.sessionId === sessionId && binding.role === 'check' && !binding.taintedAsAuthor
  )
}

export async function pathPair(path: string): Promise<readonly [string, string]> {
  const resolved = resolve(path)
  const real = await realpath(resolved).catch(() => resolved)
  return [resolved, real]
}

export function pairInside(
  parent: readonly [string, string],
  child: readonly [string, string]
): boolean {
  return (
    isInsidePath(parent[0], child[0]) ||
    isInsidePath(parent[1], child[1]) ||
    isInsidePath(parent[0], child[1]) ||
    isInsidePath(parent[1], child[0])
  )
}

export function pairsOverlap(a: readonly [string, string], b: readonly [string, string]): boolean {
  return a[0] === b[0] || a[1] === b[1] || a[0] === b[1] || a[1] === b[0]
}
