import { useRef, useState } from 'react'
import { translate } from '@/i18n/i18n'
import type { LocalArtifact } from '../../../../shared/local-artifacts'

export function useLocalArtifactTrash(
  onRemoved: (removed: readonly LocalArtifact[]) => void,
  setActionError: (error: string | null) => void
) {
  const inFlight = useRef(false)
  const [deleting, setDeleting] = useState(false)
  const [deleted, setDeleted] = useState({ count: 0, version: 0 })

  const trash = async (batch: readonly LocalArtifact[]): Promise<void> => {
    if (inFlight.current) {
      return
    }
    inFlight.current = true
    setDeleting(true)
    setActionError(null)
    try {
      const result = await window.api.localArtifacts.trash(
        batch.map(({ entry, revision }) => ({ entry, revision }))
      )
      if (result.deleted > 0) {
        onRemoved(batch.slice(0, result.deleted))
        setDeleted((previous) => ({ count: result.deleted, version: previous.version + 1 }))
      }
      const failed = result.failure && batch[result.deleted]
      if (failed) {
        setActionError(
          result.failure === 'changed'
            ? translate(
                'auto.components.artifacts.trashChanged',
                'Could not delete “{{name}}” because it changed or is missing. Refresh to try again.',
                { name: failed.name }
              )
            : translate(
                'auto.components.artifacts.trashStopped',
                'Could not move “{{name}}” to Trash. Deletion stopped.',
                { name: failed.name }
              )
        )
      }
    } catch {
      setActionError(
        translate(
          'auto.components.artifacts.trashFailed',
          'Could not delete the selected artifacts.'
        )
      )
    } finally {
      inFlight.current = false
      setDeleting(false)
    }
  }

  return { deleting, deleted, trash }
}
