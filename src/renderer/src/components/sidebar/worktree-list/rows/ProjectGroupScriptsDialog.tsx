import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { ProjectGroup } from '../../../../../../shared/project-group-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host'

export function ProjectGroupScriptsDialog({
  group,
  hostId,
  onClose
}: {
  group: ProjectGroup
  hostId?: ExecutionHostId
  onClose: () => void
}): React.JSX.Element {
  const [setup, setSetup] = useState(group.folderScripts?.setup ?? '')
  const [archive, setArchive] = useState(group.folderScripts?.archive ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)
  const save = async (): Promise<void> => {
    setSaving(true)
    const folderScripts = setup.trim() || archive.trim() ? { setup, archive } : null
    try {
      const saved = await useAppStore
        .getState()
        .updateProjectGroup(group.id, { folderScripts }, { hostId })
      const updated = useAppStore
        .getState()
        .projectGroups.find(
          (row) =>
            row.id === group.id &&
            getRepoExecutionHostId(row) === (hostId ?? getRepoExecutionHostId(group))
        )
      if (
        !saved ||
        !updated ||
        (updated.folderScripts?.setup ?? '') !== (folderScripts?.setup ?? '') ||
        (updated.folderScripts?.archive ?? '') !== (folderScripts?.archive ?? '')
      ) {
        setError(true)
        return
      }
      onClose()
    } catch {
      setError(true)
    } finally {
      setSaving(false)
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent surface="security" scrollable className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {translate('sidebar.groupScripts.title', 'Folder workspace scripts')}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'sidebar.groupScripts.description',
              'Scripts run in the workspace folder on the group’s host. Setup runs when a workspace is created. Archive asks before it runs.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="group-folder-setup">
            {translate(
              'auto.components.settings.RepositoryHooksSection.52b31baf02',
              'Setup Script'
            )}
          </Label>
          <Textarea
            id="group-folder-setup"
            rows={4}
            maxLength={65_536}
            value={setup}
            onChange={(event) => setSetup(event.target.value)}
            className="font-mono"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="group-folder-archive">
            {translate(
              'auto.components.settings.RepositoryHooksSection.9a100323ff',
              'Archive Script'
            )}
          </Label>
          <Textarea
            id="group-folder-archive"
            rows={4}
            maxLength={65_536}
            value={archive}
            onChange={(event) => setArchive(event.target.value)}
            className="font-mono"
          />
        </div>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {translate('sidebar.groupScripts.notSaved', 'The host did not save these scripts.')}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            {translate('sidebar.setupImport.cancel', 'Cancel')}
          </Button>
          <Button onClick={() => void save()} disabled={saving}>
            {translate('sidebar.setupImport.save', 'Save scripts')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
