import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { getWorkstreamsBridge } from '@/fork-workstreams/workstreams-bridge-access'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { isValidPipelineId } from '../../../../../shared/fork-workstreams/pipeline-yaml'
import type { PipelineStarterKind } from '../../../../../shared/fork-workstreams/workstream-pipeline-types'

const STARTERS: readonly {
  kind: PipelineStarterKind
  title: string
  description: string
  defaultName: string
}[] = [
  {
    kind: 'feature',
    title: translate('auto.components.settings.pipelines.NewPipelineDialog.5b7f36d9c9', 'Feature'),
    description: translate(
      'auto.components.settings.pipelines.NewPipelineDialog.cb58088945',
      'Brainstorm, tech spec, implement, simplify, review, draft PR'
    ),
    defaultName: 'Feature copy'
  },
  {
    kind: 'bug-fix',
    title: translate('auto.components.settings.pipelines.NewPipelineDialog.118130d411', 'Bug fix'),
    description: translate(
      'auto.components.settings.pipelines.NewPipelineDialog.242ebff155',
      'Reproduce, fix, simplify, review, draft PR'
    ),
    defaultName: 'Bug fix copy'
  },
  {
    kind: 'blank',
    title: translate('auto.components.settings.pipelines.NewPipelineDialog.6e764e0360', 'Blank'),
    description: translate(
      'auto.components.settings.pipelines.NewPipelineDialog.ab1d78cc22',
      'One empty stage'
    ),
    defaultName: 'Custom'
  }
]

function slugifyPipelineId(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
}

export function NewPipelineDialog({
  open,
  onOpenChange,
  onCreated
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (pipelineId: string) => Promise<void>
}): React.JSX.Element {
  const [starterKind, setStarterKind] = useState<PipelineStarterKind>('feature')
  const [newName, setNewName] = useState('Feature copy')
  const [newId, setNewId] = useState('feature-copy')
  const [idEditedManually, setIdEditedManually] = useState(false)
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

  const handleCreatePipeline = async (event: React.SyntheticEvent): Promise<void> => {
    event.preventDefault()
    const bridge = getWorkstreamsBridge()
    if (!bridge || typeof bridge.pipelineCreate !== 'function') {
      return
    }
    const trimmedName = newName.trim()
    const trimmedId = newId.trim()
    if (!trimmedName) {
      setCreateError(
        translate('settings.pipelines.create.nameRequired', 'Pipeline name is required.')
      )
      return
    }
    if (!isValidPipelineId(trimmedId)) {
      setCreateError(
        translate(
          'settings.pipelines.create.invalidId',
          'ID must start with a lowercase letter or digit and use only lowercase letters, digits, _ or -.'
        )
      )
      return
    }
    setCreating(true)
    setCreateError(null)
    try {
      const result = await bridge.pipelineCreate({
        id: trimmedId,
        name: trimmedName,
        starter: starterKind
      })
      onOpenChange(false)
      await onCreated(result.pipeline.id)
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : String(error))
    } finally {
      setCreating(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={(event) => void handleCreatePipeline(event)} className="space-y-4">
          <DialogHeader>
            <DialogTitle>
              {translate('settings.pipelines.create.title', 'New pipeline')}
            </DialogTitle>
            <DialogDescription>
              {translate(
                'settings.pipelines.create.description',
                'Start from a built-in template or a blank stage.'
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label>{translate('settings.pipelines.create.startFrom', 'Start from')}</Label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {STARTERS.map((starter) => {
                const pressed = starterKind === starter.kind
                return (
                  <button
                    key={starter.kind}
                    type="button"
                    aria-pressed={pressed}
                    onClick={() => {
                      setStarterKind(starter.kind)
                      if (!idEditedManually) {
                        setNewName(starter.defaultName)
                        setNewId(slugifyPipelineId(starter.defaultName))
                      }
                    }}
                    className={cn(
                      'rounded-lg border p-3 text-left transition-colors',
                      pressed
                        ? 'border-primary bg-primary/10 ring-1 ring-primary'
                        : 'border-border bg-card hover:bg-accent/50'
                    )}
                  >
                    <div className="text-xs font-semibold text-foreground">
                      {translate(`settings.pipelines.starter.${starter.kind}.title`, starter.title)}
                    </div>
                    <div className="mt-1 text-2xs text-muted-foreground">
                      {translate(
                        `settings.pipelines.starter.${starter.kind}.description`,
                        starter.description
                      )}
                    </div>
                  </button>
                )
              })}
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="new-pipeline-name">
                {translate('settings.pipelines.create.name', 'Name')}
              </Label>
              <Input
                id="new-pipeline-name"
                aria-label={translate('settings.pipelines.create.name', 'Name')}
                value={newName}
                onChange={(event) => {
                  setNewName(event.target.value)
                  if (!idEditedManually) {
                    setNewId(slugifyPipelineId(event.target.value))
                  }
                }}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-pipeline-id">
                {translate('settings.pipelines.create.id', 'File ID')}
              </Label>
              <Input
                id="new-pipeline-id"
                aria-label={translate('settings.pipelines.create.id', 'File ID')}
                value={newId}
                onChange={(event) => {
                  setIdEditedManually(true)
                  setNewId(event.target.value)
                }}
              />
              <p className="font-mono text-2xs text-muted-foreground">
                {newId.trim()
                  ? translate(
                      'auto.components.settings.pipelines.NewPipelineDialog.4252bd149c',
                      '{{value0}}.yaml',
                      { value0: newId.trim() }
                    )
                  : translate(
                      'auto.components.settings.pipelines.NewPipelineDialog.0b92ee4578',
                      'untitled.yaml'
                    )}
              </p>
            </div>
          </div>
          {createError ? (
            <p role="alert" className="text-xs text-destructive">
              {createError}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {translate('common.cancel', 'Cancel')}
            </Button>
            <Button type="submit" variant="default" disabled={creating}>
              {creating
                ? translate('settings.pipelines.create.creating', 'Creating…')
                : translate('settings.pipelines.create.submit', 'Create pipeline')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
