import { useMemo } from 'react'
import type { IssueRecord } from '../../../../../shared/issues/issue-types'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { IssueTarget } from '@/runtime/runtime-issues-client'
import { useAppStore } from '@/store'
import { issuesClientTarget } from '@/store/slices/issues'

export type WorkflowEditorTarget = {
  client: RuntimeClientTarget
  target: IssueTarget
  /** A folder project has no unmerged branches, so the branch guard does not apply. */
  isFolderProject: boolean
  issues: readonly IssueRecord[]
}

const FOLDER_PROJECT_PREFIX = 'folder:'

/** The host, scope and loaded issues behind an issues target key; null once that view is gone. */
export function useWorkflowEditorTarget(targetKey: string): WorkflowEditorTarget | null {
  const present = useAppStore((current) => current.issuesTargets[targetKey] !== undefined)
  const environmentId = useAppStore((current) => current.issuesTargets[targetKey]?.environmentId)
  const target = useAppStore((current) => current.issuesTargets[targetKey]?.target)
  const issues = useAppStore((current) => current.issuesTargets[targetKey]?.issues)
  const client = useMemo(() => issuesClientTarget(environmentId), [environmentId])
  return useMemo(
    () =>
      present && target && issues
        ? {
            client,
            target,
            isFolderProject: target.project?.startsWith(FOLDER_PROJECT_PREFIX) === true,
            issues
          }
        : null,
    [present, client, target, issues]
  )
}
