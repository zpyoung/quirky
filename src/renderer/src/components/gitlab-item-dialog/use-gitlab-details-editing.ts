import { gitLabApiFor } from '@/runtime/gitlab-owner-api'
import { useCallback, useRef } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { GitLabMRUpdate, GitLabWorkItem } from '../../../../shared/gitlab-types'
import {
  formatGitLabLabelDraft,
  normalizeGitLabLabels,
  parseGitLabLabelDraft,
  showGitLabMutationError
} from '../gitlab-item-dialog-parts'
import type { GitLabDialogRepoSelector } from './gitlab-item-dialog-types'
import type { GitLabItemDialogState } from './use-gitlab-item-dialog-state'

function withoutLabels(labels: readonly string[], excluded: readonly string[]): string[] {
  const excludedKeys = new Set(excluded.map((label) => label.toLowerCase()))
  return labels.filter((label) => !excludedKeys.has(label.trim().toLowerCase()))
}

export function useGitLabDetailsEditing(
  item: GitLabWorkItem | null,
  repoSelector: GitLabDialogRepoSelector | null,
  state: GitLabItemDialogState
) {
  const {
    bodyDraft,
    details,
    labelDraft,
    labelOptions,
    labelOptionsLoading,
    mountedRef,
    setBodyDraft,
    setDetails,
    setDetailsSaving,
    setEditingDetails,
    setLabelDraft,
    setLabelOptions,
    setLabelOptionsLoading,
    setTitleDraft,
    titleDraft
  } = state
  // the form keeps its drafts across rereads, so only the values it opened with show what the user changed
  const editStartRef = useRef<{
    title: string
    body: string
    labels: string[]
    unconfirmedUpdates: GitLabMRUpdate
  } | null>(null)
  const loadGitLabLabelOptions = useCallback(async (): Promise<void> => {
    if (!repoSelector || labelOptions !== null || labelOptionsLoading) {
      return
    }
    setLabelOptionsLoading(true)
    try {
      const labels = await gitLabApiFor(repoSelector).listLabels(repoSelector)
      if (mountedRef.current) {
        setLabelOptions(normalizeGitLabLabels(labels))
      }
    } catch {
      if (mountedRef.current) {
        setLabelOptions([])
      }
    } finally {
      if (mountedRef.current) {
        setLabelOptionsLoading(false)
      }
    }
  }, [
    labelOptions,
    labelOptionsLoading,
    mountedRef,
    repoSelector,
    setLabelOptions,
    setLabelOptionsLoading
  ])

  const handleStartDetailsEdit = useCallback((): void => {
    if (!item || !details || item.type !== 'mr') {
      return
    }
    const title = details.item.title || item.title
    const labels = normalizeGitLabLabels(details.item.labels ?? item.labels)
    editStartRef.current = { title, body: details.body, labels, unconfirmedUpdates: {} }
    setTitleDraft(title)
    setBodyDraft(details.body)
    setLabelDraft(formatGitLabLabelDraft(labels))
    setEditingDetails(true)
    void loadGitLabLabelOptions()
  }, [
    details,
    item,
    loadGitLabLabelOptions,
    setBodyDraft,
    setEditingDetails,
    setLabelDraft,
    setTitleDraft
  ])

  const handleCancelDetailsEdit = useCallback((): void => {
    setEditingDetails(false)
    setTitleDraft('')
    setBodyDraft('')
    setLabelDraft('')
  }, [setBodyDraft, setEditingDetails, setLabelDraft, setTitleDraft])

  const handleSaveDetails = useCallback(async (): Promise<void> => {
    const editStart = editStartRef.current
    if (!item || !details || !editStart || !repoSelector || item.type !== 'mr') {
      return
    }
    const nextTitle = titleDraft.trim()
    const nextBody = bodyDraft
    const nextLabels = parseGitLabLabelDraft(labelDraft)
    if (!nextTitle) {
      toast.error(translate('auto.components.GitLabItemDialog.98718490e4', 'MR title is required.'))
      return
    }

    // a failed save may still have landed, so what it changed is sent again, even when undone since
    const { unconfirmedUpdates } = editStart
    const retriedLabels = [
      ...(unconfirmedUpdates.addLabels ?? []),
      ...(unconfirmedUpdates.removeLabels ?? [])
    ]
    const addLabels = withoutLabels(nextLabels, withoutLabels(editStart.labels, retriedLabels))
    const removeLabels = withoutLabels(
      normalizeGitLabLabels([...editStart.labels, ...retriedLabels]),
      nextLabels
    )
    const updates: GitLabMRUpdate = {}
    if (nextTitle !== editStart.title || unconfirmedUpdates.title !== undefined) {
      updates.title = nextTitle
    }
    if (nextBody !== editStart.body || unconfirmedUpdates.body !== undefined) {
      updates.body = nextBody
    }
    if (addLabels.length > 0) {
      updates.addLabels = addLabels
    }
    if (removeLabels.length > 0) {
      updates.removeLabels = removeLabels
    }
    if (Object.keys(updates).length === 0) {
      handleCancelDetailsEdit()
      return
    }

    setDetailsSaving(true)
    editStart.unconfirmedUpdates = updates
    try {
      const res = await gitLabApiFor(repoSelector).updateMR({
        ...repoSelector,
        iid: item.number,
        updates
      })
      if (res.ok) {
        if (mountedRef.current) {
          setDetails((current) =>
            current
              ? {
                  ...current,
                  body: updates.body ?? current.body,
                  item: {
                    ...current.item,
                    title: updates.title ?? current.item.title,
                    labels: normalizeGitLabLabels([
                      ...withoutLabels(current.item.labels ?? item.labels, removeLabels),
                      ...addLabels
                    ])
                  }
                }
              : current
          )
          setLabelOptions((current) =>
            current ? normalizeGitLabLabels([...current, ...nextLabels]) : current
          )
          setEditingDetails(false)
          setTitleDraft('')
          setBodyDraft('')
          setLabelDraft('')
          useAppStore.getState().recordFeatureInteraction('gitlab-tasks')
        }
      } else if (mountedRef.current) {
        toast.error(res.error)
      }
    } catch (error) {
      if (mountedRef.current) {
        showGitLabMutationError(error)
      }
    } finally {
      if (mountedRef.current) {
        setDetailsSaving(false)
      }
    }
  }, [
    bodyDraft,
    details,
    handleCancelDetailsEdit,
    item,
    labelDraft,
    mountedRef,
    repoSelector,
    setBodyDraft,
    setDetails,
    setDetailsSaving,
    setEditingDetails,
    setLabelDraft,
    setLabelOptions,
    setTitleDraft,
    titleDraft
  ])

  return {
    handleCancelDetailsEdit,
    handleSaveDetails,
    handleStartDetailsEdit,
    loadGitLabLabelOptions
  }
}

export type GitLabDetailsEditing = ReturnType<typeof useGitLabDetailsEditing>
