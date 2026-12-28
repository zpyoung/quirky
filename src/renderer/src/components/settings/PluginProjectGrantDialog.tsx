import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { PluginHostListEntry } from '../../../../preload/api-types'
import type { PluginHostProjectChoice } from '../../../../preload/api/plugin-host-api'
import { translate } from '@/i18n/i18n'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../ui/dialog'
import { Label } from '../ui/label'

type PluginProjectGrantDialogProps = {
  plugin: PluginHostListEntry | null
  onCancel: () => void
  onSave: (pluginKey: string, projectKeys: string[], autoGrantFuture?: boolean) => Promise<void>
}

/** Lets the owner pick which of this host's projects one plugin may use. */
export function PluginProjectGrantDialog({
  plugin,
  onCancel,
  onSave
}: PluginProjectGrantDialogProps): React.JSX.Element {
  const [choices, setChoices] = useState<PluginHostProjectChoice[] | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(plugin?.projectScopes)
  )
  const [autoGrantFuture, setAutoGrantFuture] = useState(
    () => plugin?.projectAccess?.autoGrantFuture ?? false
  )
  const futureGrantsSupported = plugin?.projectAccess?.autoGrantFuture !== undefined
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const open = Boolean(plugin)

  useEffect(() => {
    if (!open) {
      return
    }
    let stale = false
    window.api.plugins.listProjectChoices?.().then(
      (next) => !stale && setChoices(next),
      () =>
        !stale &&
        setError(
          translate(
            'auto.components.settings.PluginProjectGrantDialog.loadFailed',
            'Could not load projects.'
          )
        )
    )
    return () => {
      stale = true
    }
  }, [open])

  // Grants for projects since removed are not selectable, so saving drops them.
  const picked = (choices ?? []).filter((choice) => selected.has(choice.key))
  const allSelected = picked.length > 0 && picked.length === choices?.length

  const toggle = (key: string, checked: boolean): void =>
    setSelected((current) => {
      const next = new Set(current)
      if (checked) {
        next.add(key)
      } else {
        next.delete(key)
      }
      return next
    })

  const save = async (): Promise<void> => {
    if (!plugin) {
      return
    }
    setSaving(true)
    setError(null)
    try {
      await onSave(
        plugin.pluginKey,
        picked.map((choice) => choice.key),
        futureGrantsSupported ? autoGrantFuture : undefined
      )
    } catch (cause) {
      console.warn('[plugins] saving project access failed:', cause)
      setError(
        translate(
          'auto.components.settings.PluginProjectGrantDialog.saveFailed',
          'Could not save project access.'
        )
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !saving && onCancel()}>
      <DialogContent surface="security">
        <DialogHeader>
          <DialogTitle>
            {translate(
              'auto.components.settings.PluginProjectGrantDialog.title',
              'Choose projects'
            )}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'auto.components.settings.PluginProjectGrantDialog.description',
              '{{value0}} can use only the projects and folder workspaces you select.',
              { value0: plugin?.name ?? '' }
            )}
          </DialogDescription>
        </DialogHeader>
        {choices === null && !error ? (
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        ) : null}
        {choices?.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {translate(
              'auto.components.settings.PluginProjectGrantDialog.empty',
              'Add a project or folder workspace first.'
            )}
          </p>
        ) : null}
        {choices?.length ? (
          <div className="flex min-w-0 flex-col gap-3">
            <Label className="flex items-center gap-2 border-b border-border pb-3">
              <Checkbox
                checked={allSelected ? true : picked.length > 0 ? 'indeterminate' : false}
                disabled={saving}
                onCheckedChange={() =>
                  setSelected(new Set(allSelected ? [] : choices.map((choice) => choice.key)))
                }
              />
              {translate(
                'auto.components.settings.PluginProjectGrantDialog.selectAll',
                'Select all'
              )}
            </Label>
            <ul className="scrollbar-sleek flex max-h-72 flex-col gap-3 overflow-y-auto p-1">
              {choices.map((choice) => (
                <li key={choice.key}>
                  <Label className="flex min-w-0 items-center gap-2 font-normal">
                    <Checkbox
                      data-project-key={choice.key}
                      checked={selected.has(choice.key)}
                      disabled={saving}
                      onCheckedChange={(checked) => toggle(choice.key, checked === true)}
                    />
                    <span className="truncate">{choice.name}</span>
                    {choice.kind === 'folder' ? (
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {translate(
                          'auto.components.settings.PluginProjectGrantDialog.folder',
                          'Folder workspace'
                        )}
                      </span>
                    ) : null}
                  </Label>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {futureGrantsSupported ? (
          <div className="space-y-1">
            <Label className="flex items-center gap-2">
              <Checkbox
                checked={autoGrantFuture}
                disabled={saving}
                onCheckedChange={(checked) => setAutoGrantFuture(checked === true)}
              />
              {translate(
                'auto.components.settings.PluginProjectGrantDialog.autoGrantFuture',
                'Automatically grant future projects and folder workspaces'
              )}
            </Label>
            <p className="pl-6 text-xs text-muted-foreground">
              {translate(
                'auto.components.settings.PluginProjectGrantDialog.autoGrantFutureDescription',
                'Projects and folder workspaces added later are granted without asking again.'
              )}
            </p>
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" disabled={saving} onClick={onCancel}>
            {translate('auto.components.settings.PluginProjectGrantDialog.cancel', 'Cancel')}
          </Button>
          <Button disabled={saving || picked.length === 0} onClick={() => void save()}>
            {saving ? <Loader2 className="animate-spin" /> : null}
            {translate('auto.components.settings.PluginProjectGrantDialog.save', 'Save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
