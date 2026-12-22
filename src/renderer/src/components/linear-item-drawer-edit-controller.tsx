import { useCallback, useState } from 'react'
import { toast } from 'sonner'

import { useAppStore } from '@/store'
import {
  useTeamStates,
  useTeamLabels,
  useTeamMembers,
  useImmediateMutation
} from '@/hooks/useIssueMetadata'
import { linearUpdateIssue } from '@/runtime/runtime-linear-issue-mutations'
import { translate } from '@/i18n/i18n'
import { formatLinearEstimateInput } from '@/components/linear-item-drawer-edit-controls'
import type {
  LinearEditState,
  LinearIssueEditSectionProps
} from '@/components/linear-item-drawer-types'
import type { LinearIssueUpdate } from '../../../shared/issue-mutation-types'
import { defaultScopeSource } from '@/lib/default-creation-host'

export function useLinearIssueEditController({
  issue,
  editState,
  onEditStateChange,
  sourceContext
}: LinearIssueEditSectionProps) {
  const [labelPopoverOpen, setLabelPopoverOpen] = useState(false)
  const [estimatePopoverOpen, setEstimatePopoverOpen] = useState(false)
  const patchLinearIssue = useAppStore((s) => s.patchLinearIssue)
  const settings = useAppStore((s) => s.settings)
  const providerSettings = sourceContext ?? defaultScopeSource(settings)
  const { isPending, run } = useImmediateMutation()

  const {
    state: localState,
    priority: localPriority,
    estimate: localEstimate,
    assignee: localAssignee,
    labelIds: localLabelIds,
    labels: localLabels
  } = editState
  const [estimateInput, setEstimateInput] = useState(() => formatLinearEstimateInput(localEstimate))

  const teamId = issue.team?.id || null
  const states = useTeamStates(teamId, providerSettings, issue.workspaceId)
  const labels = useTeamLabels(teamId, providerSettings, issue.workspaceId)
  const members = useTeamMembers(teamId, providerSettings, issue.workspaceId)

  const handleEstimatePopoverOpenChange = useCallback(
    (open: boolean) => {
      setEstimatePopoverOpen(open)
      if (open) {
        setEstimateInput(formatLinearEstimateInput(localEstimate))
      }
    },
    [localEstimate]
  )

  const editIssue = useCallback(
    (
      field: string,
      updates: LinearIssueUpdate,
      next: Partial<LinearEditState>,
      previous: Partial<LinearEditState>
    ): void => {
      const apply = (patch: Partial<LinearEditState>): void => {
        onEditStateChange(patch)
        patchLinearIssue(issue.id, patch, { sourceContext })
      }
      void run(field, {
        mutate: () => linearUpdateIssue(providerSettings, issue.id, updates, issue.workspaceId),
        onOptimistic: () => apply(next),
        onRevert: () => apply(previous),
        onSuccess: () => {
          if (field !== 'estimate') {
            useAppStore.getState().invalidateLinearIssueLists({ sourceContext })
          }
          useAppStore.getState().recordFeatureInteraction('linear-tasks')
        },
        onError: (err) => toast.error(err)
      })
    },
    [
      issue.id,
      issue.workspaceId,
      onEditStateChange,
      patchLinearIssue,
      providerSettings,
      run,
      sourceContext
    ]
  )

  const handleStateChange = useCallback(
    (stateId: string) => {
      const target = states.data.find((state) => state.id === stateId)
      if (target) {
        const state = { name: target.name, type: target.type, color: target.color }
        editIssue('state', { stateId }, { state }, { state: localState })
      }
    },
    [editIssue, localState, states.data]
  )

  const handlePriorityChange = useCallback(
    (value: string) => {
      const priority = Number.parseInt(value, 10)
      editIssue('priority', { priority }, { priority }, { priority: localPriority })
    },
    [editIssue, localPriority]
  )

  const handleEstimateChange = useCallback(
    (estimate: number | null) => {
      setEstimatePopoverOpen(false)
      editIssue('estimate', { estimate }, { estimate }, { estimate: localEstimate })
    },
    [editIssue, localEstimate]
  )
  const handleEstimateSubmit = useCallback(() => {
    const trimmed = estimateInput.trim()
    if (!trimmed) {
      handleEstimateChange(null)
      return
    }

    const estimate = Number(trimmed)
    if (!Number.isInteger(estimate) || estimate < 0) {
      toast.error(
        translate(
          'auto.components.LinearItemDrawer.0be31fef8e',
          'Estimate must be a non-negative integer'
        )
      )
      return
    }

    handleEstimateChange(estimate)
  }, [estimateInput, handleEstimateChange])

  const handleAssigneeChange = useCallback(
    (memberId: string) => {
      const member = members.data.find((candidate) => candidate.id === memberId)
      editIssue(
        'assignee',
        { assigneeId: memberId === '__unassign__' ? null : memberId },
        {
          assignee: member && {
            id: member.id,
            displayName: member.displayName,
            avatarUrl: member.avatarUrl
          }
        },
        { assignee: localAssignee }
      )
    },
    [editIssue, localAssignee, members.data]
  )

  const handleLabelToggle = useCallback(
    (labelId: string) => {
      const labelIds = localLabelIds.includes(labelId)
        ? localLabelIds.filter((id) => id !== labelId)
        : [...localLabelIds, labelId]
      const names = labelIds
        .map((id) => labels.data.find((label) => label.id === id)?.name)
        .filter((name): name is string => !!name)
      editIssue(
        'labels',
        { labelIds },
        { labelIds, labels: names },
        { labelIds: localLabelIds, labels: localLabels }
      )
    },
    [editIssue, labels.data, localLabelIds, localLabels]
  )

  const currentStateId = states.data.find(
    (s) => s.name === localState.name && s.type === localState.type
  )?.id
  const statePending = isPending('state')
  const priorityPending = isPending('priority')
  const estimatePending = isPending('estimate')
  const assigneePending = isPending('assignee')
  const labelsPending = isPending('labels')
  const labelSummary =
    localLabels.length === 0
      ? '+ Label'
      : localLabels.length === 1
        ? localLabels[0]
        : `${localLabels[0]} +${localLabels.length - 1}`

  const checkIcon = (
    <svg className="size-2.5" viewBox="0 0 12 12" fill="none">
      <path
        d="M2 6l3 3 5-5"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )

  return {
    labelPopoverOpen,
    setLabelPopoverOpen,
    estimatePopoverOpen,
    localState,
    localPriority,
    localEstimate,
    localAssignee,
    localLabelIds,
    localLabels,
    estimateInput,
    setEstimateInput,
    states,
    labels,
    members,
    handleEstimatePopoverOpenChange,
    handleStateChange,
    handlePriorityChange,
    handleEstimateChange,
    handleEstimateSubmit,
    handleAssigneeChange,
    handleLabelToggle,
    currentStateId,
    statePending,
    priorityPending,
    estimatePending,
    assigneePending,
    labelsPending,
    labelSummary,
    checkIcon
  }
}

export type LinearIssueEditController = ReturnType<typeof useLinearIssueEditController>
