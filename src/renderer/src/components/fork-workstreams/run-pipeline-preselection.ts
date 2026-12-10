import { translate } from '@/i18n/i18n'
import type { WorkstreamOneOffPreflightResult } from '../../../../shared/fork-workstreams/one-off-run-contract'
import type { IssueKind } from '../../../../shared/issues/issue-types'
import type { PipelineLibraryEntry } from '../../../../shared/fork-workstreams/workstream-pipeline-types'
import type { TrackerRef } from '../../../../shared/fork-workstreams/workstream-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { NONE_PIPELINE_OPTION, resolvePipelineSelection } from './ChangePipelineDialog'

export type PreflightPipeline = WorkstreamOneOffPreflightResult['pipelines'][number]

export const KNOWN_REFUSAL_REASONS = ['one_off_run_active', 'workspace_in_other_workstream']

export function trackerFromWorktree(worktree: Worktree | undefined): TrackerRef | null {
  const item = worktree?.linkedWorkItem
  if (!item || item.type !== 'issue') {
    return null
  }
  return {
    provider: item.provider,
    key: item.jiraIdentifier ?? item.linearIdentifier ?? `#${item.number}`,
    url: item.url,
    title: item.title
  }
}

export function readFailureReason(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) {
    return null
  }
  const data: unknown = Reflect.get(error, 'data')
  const dataReason = typeof data === 'object' && data !== null ? Reflect.get(data, 'reason') : null
  if (typeof dataReason === 'string') {
    return dataReason
  }
  const code: unknown = Reflect.get(error, 'code')
  if (typeof code === 'string' && KNOWN_REFUSAL_REASONS.includes(code)) {
    return code
  }
  const message: unknown = Reflect.get(error, 'message')
  return typeof message === 'string'
    ? (KNOWN_REFUSAL_REASONS.find((reason) => message.includes(reason)) ?? null)
    : null
}

export function unavailableReason(
  pipeline: PreflightPipeline,
  library: readonly PipelineLibraryEntry[]
): string {
  if (pipeline.reason === 'invalid') {
    return translate(
      'components.fork-workstreams.one-off-dialogs.run.reasonInvalid',
      'Fix this pipeline in Settings › Pipelines'
    )
  }
  const usesBaseCheck =
    library
      .find((entry) => entry.id === pipeline.id)
      ?.definition?.stages.some(
        (stage) => stage.gate.kind === 'evidence' && stage.gate.check === 'fails-at-base-passes-now'
      ) ?? false
  return usesBaseCheck
    ? translate(
        'components.fork-workstreams.one-off-dialogs.run.reasonNeedsGitBase',
        'needs git (base-commit check)'
      )
    : translate(
        'components.fork-workstreams.one-off-dialogs.run.reasonNeedsGitPr',
        'needs git (draft PR gate)'
      )
}

export type PipelinePreselection = {
  selectedId: string
  preselection: 'issue' | 'last' | null
}

/** Picks the pipeline to show: the user's pick, else the linked issue's, else last used, else the first available. */
export function resolvePipelinePreselection({
  pickedPipelineId,
  pipelines,
  library,
  issueKind,
  lastPipelineId
}: {
  pickedPipelineId: string | undefined
  pipelines: readonly PreflightPipeline[]
  library: readonly PipelineLibraryEntry[]
  issueKind: IssueKind | null
  lastPipelineId: string | null
}): PipelinePreselection {
  const availableIds = new Set(pipelines.filter((pipeline) => pipeline.available).map((p) => p.id))
  if (pickedPipelineId !== undefined && availableIds.has(pickedPipelineId)) {
    return { selectedId: pickedPipelineId, preselection: null }
  }
  const availableEntries = library.filter((entry) => availableIds.has(entry.id))
  const fromIssue = resolvePipelineSelection(availableEntries, undefined, issueKind).value
  if (fromIssue !== NONE_PIPELINE_OPTION) {
    return { selectedId: fromIssue, preselection: 'issue' }
  }
  if (lastPipelineId !== null && availableIds.has(lastPipelineId)) {
    return { selectedId: lastPipelineId, preselection: 'last' }
  }
  const first = pipelines.find((pipeline) => pipeline.available)
  return { selectedId: first?.id ?? '', preselection: null }
}
