import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, Loader2, Plus } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { getWorkstreamsBridge } from '@/fork-workstreams/workstreams-bridge-access'
import { translate } from '@/i18n/i18n'
import { discoverSkillsForRuntimeTarget } from '@/runtime/runtime-skills-client'
import {
  applyPipelinePatchToYaml,
  parsePipelineYaml,
  validatePipelineLibrary
} from '../../../../../shared/fork-workstreams/pipeline-yaml'
import type {
  PipelineDefinition,
  PipelineLibraryEntry,
  PipelineStage,
  PipelineValidationIssue
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import { NewPipelineDialog } from './NewPipelineDialog'
import {
  createEmptyStage,
  evaluatePipelineLibraryDraft,
  fileNameForEntry,
  formatIssueLine,
  uniqueStageId,
  type PipelineEditorMode
} from './pipeline-library-draft'
import { PipelineCanvas } from './PipelineCanvas'
import { PipelineMetadataForm } from './PipelineMetadataForm'
import { PipelineYamlEditor, salvageEditablePipelineDefinition } from './PipelineYamlEditor'
import { StageEditorPopover, type StagePopoverTab } from './StageEditorPopover'

/** Skill names the pipeline host's launch check accepts; a host without `pipeline.stageSkills`
 *  falls back to bare discovery names, which omit Claude plugin skills. */
async function loadStageSkillNames(): Promise<string[]> {
  const bridge = getWorkstreamsBridge()
  if (bridge && typeof bridge.pipelineStageSkills === 'function') {
    const listed = await bridge.pipelineStageSkills().catch(() => null)
    if (listed) {
      return listed.skills
    }
  }
  const result = await discoverSkillsForRuntimeTarget({ kind: 'local' } as const)
  return result.skills.map((skill) => skill.name)
}

export function PipelinesSettingsSection(): React.JSX.Element {
  const [entries, setEntries] = useState<PipelineLibraryEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [unavailable, setUnavailable] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selectedIdRef = useRef<string | null>(null)
  selectedIdRef.current = selectedId
  const [editorMode, setEditorMode] = useState<PipelineEditorMode>('form')
  const [draftYaml, setDraftYaml] = useState('')
  const [draftDef, setDraftDef] = useState<PipelineDefinition | null>(null)
  const [isDirty, setIsDirty] = useState(false)
  const isDirtyRef = useRef(false)
  isDirtyRef.current = isDirty
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [selectedStageId, setSelectedStageId] = useState<string | null>(null)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [popoverTab, setPopoverTab] = useState<StagePopoverTab>('instructions')
  const [availableSkills, setAvailableSkills] = useState<string[]>([])
  const [newModalOpen, setNewModalOpen] = useState(false)

  const loadEntryIntoDraft = useCallback((entry: PipelineLibraryEntry) => {
    setDraftYaml(entry.rawYaml)
    setDraftDef(entry.definition ?? salvageEditablePipelineDefinition(entry.id, entry.rawYaml))
    setIsDirty(false)
    setSaveError(null)
  }, [])

  const reloadLibrary = useCallback(
    async (preferredId?: string) => {
      const bridge = getWorkstreamsBridge()
      if (!bridge || typeof bridge.pipelineList !== 'function') {
        setUnavailable(true)
        setLoading(false)
        return
      }
      try {
        const result = await bridge.pipelineList({})
        const validated = validatePipelineLibrary(result.pipelines)
        setEntries(validated)
        setUnavailable(false)
        setLoadError(null)
        const targetId = preferredId ?? selectedIdRef.current
        const nextEntry =
          (targetId ? validated.find((item) => item.id === targetId) : undefined) ?? validated[0]
        if (nextEntry) {
          selectedIdRef.current = nextEntry.id
          setSelectedId(nextEntry.id)
          loadEntryIntoDraft(nextEntry)
        } else {
          selectedIdRef.current = null
          setSelectedId(null)
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (/method_not_found|unsupported|not available|unknown method/i.test(message)) {
          setUnavailable(true)
        } else {
          setLoadError(message)
        }
      } finally {
        setLoading(false)
      }
    },
    [loadEntryIntoDraft]
  )

  useEffect(() => {
    void reloadLibrary()
    const bridge = getWorkstreamsBridge()
    if (!bridge || typeof bridge.onPipelinesChanged !== 'function') {
      return undefined
    }
    return bridge.onPipelinesChanged(() => {
      if (!isDirtyRef.current) {
        void reloadLibrary()
      }
    })
  }, [reloadLibrary])

  useEffect(() => {
    let cancelled = false
    loadStageSkillNames()
      .then((skills) => {
        if (!cancelled) {
          setAvailableSkills(skills)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  const activeEntry = useMemo(
    () => entries.find((entry) => entry.id === selectedId) ?? entries[0] ?? null,
    [entries, selectedId]
  )
  const selectPipeline = (id: string): void => {
    const next = entries.find((entry) => entry.id === id)
    if (!next) {
      return
    }
    setSelectedId(id)
    setSelectedStageId(null)
    setPopoverOpen(false)
    loadEntryIntoDraft(next)
  }

  const applyDefinitionEdit = (nextDef: PipelineDefinition): void => {
    setDraftDef(nextDef)
    setDraftYaml((currentYaml) => applyPipelinePatchToYaml(currentYaml, nextDef))
    setIsDirty(true)
    setSaveError(null)
  }

  const handleYamlChange = (nextYaml: string): void => {
    setDraftYaml(nextYaml)
    if (activeEntry) {
      const parsed = parsePipelineYaml(activeEntry.id, nextYaml)
      setDraftDef(parsed.definition ?? salvageEditablePipelineDefinition(activeEntry.id, nextYaml))
    }
    setIsDirty(true)
    setSaveError(null)
  }

  const libraryEvaluation = useMemo(
    () =>
      evaluatePipelineLibraryDraft({
        entries,
        activeEntry,
        draftYaml,
        draftDef,
        editorMode
      }),
    [activeEntry, draftDef, draftYaml, editorMode, entries]
  )

  const liveIssues = libraryEvaluation.activeIssues

  const issuesByStage = useMemo(() => {
    const map = new Map<string, PipelineValidationIssue[]>()
    for (const issue of liveIssues) {
      if (!issue.stageId) {
        continue
      }
      const existing = map.get(issue.stageId) ?? []
      existing.push(issue)
      map.set(issue.stageId, existing)
    }
    return map
  }, [liveIssues])

  const selectedStageIndex = useMemo(
    () => (draftDef ? draftDef.stages.findIndex((s) => s.id === selectedStageId) : -1),
    [draftDef, selectedStageId]
  )
  const selectedStage =
    draftDef && selectedStageIndex !== -1 ? draftDef.stages[selectedStageIndex] : null

  const handleSave = async (): Promise<void> => {
    const bridge = getWorkstreamsBridge()
    if (!bridge || !activeEntry || liveIssues.length > 0) {
      return
    }
    setSaving(true)
    setSaveError(null)
    try {
      const result =
        editorMode === 'form' && draftDef && typeof bridge.pipelineSaveDefinition === 'function'
          ? await bridge.pipelineSaveDefinition({ id: activeEntry.id, definition: draftDef })
          : await bridge.pipelineSaveYaml({ id: activeEntry.id, rawYaml: draftYaml })
      setEntries((current) =>
        validatePipelineLibrary(
          current.map((e) => (e.id === result.pipeline.id ? result.pipeline : e))
        )
      )
      loadEntryIntoDraft(result.pipeline)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  const handleAddStage = (): void => {
    if (!draftDef) {
      return
    }
    const newStage = createEmptyStage(draftDef.stages)
    const insertAt = selectedStageIndex !== -1 ? selectedStageIndex + 1 : draftDef.stages.length
    applyDefinitionEdit({
      ...draftDef,
      stages: [...draftDef.stages.slice(0, insertAt), newStage, ...draftDef.stages.slice(insertAt)]
    })
    setSelectedStageId(newStage.id)
    setPopoverTab('instructions')
    setPopoverOpen(true)
  }

  const handleMoveStage = (stageIndex: number, direction: -1 | 1): void => {
    if (!draftDef) {
      return
    }
    const targetIndex = stageIndex + direction
    if (targetIndex < 0 || targetIndex >= draftDef.stages.length) {
      return
    }
    const nextStages = [...draftDef.stages]
    const moving = nextStages[stageIndex]
    nextStages[stageIndex] = nextStages[targetIndex]
    nextStages[targetIndex] = moving
    applyDefinitionEdit({ ...draftDef, stages: nextStages })
  }

  const handleDuplicateStage = (stageIndex: number): void => {
    if (!draftDef) {
      return
    }
    const source = draftDef.stages[stageIndex]
    if (!source) {
      return
    }
    const copyId = uniqueStageId(`${source.id}-copy`, draftDef.stages)
    const cloned: PipelineStage = { ...source, id: copyId, name: `${source.name} copy` }
    applyDefinitionEdit({
      ...draftDef,
      stages: [
        ...draftDef.stages.slice(0, stageIndex + 1),
        cloned,
        ...draftDef.stages.slice(stageIndex + 1)
      ]
    })
    setSelectedStageId(copyId)
  }

  const handleDeleteStage = (stageIndex: number): void => {
    if (!draftDef || draftDef.stages.length <= 1) {
      return
    }
    const removed = draftDef.stages[stageIndex]
    applyDefinitionEdit({
      ...draftDef,
      stages: draftDef.stages.filter((_, index) => index !== stageIndex)
    })
    if (removed && selectedStageId === removed.id) {
      setSelectedStageId(null)
      setPopoverOpen(false)
    }
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        <span>{translate('settings.pipelines.loading', 'Loading pipelines…')}</span>
      </div>
    )
  }
  if (unavailable) {
    return (
      <div className="rounded-lg border border-dashed border-border bg-muted/20 p-6 text-sm text-muted-foreground">
        {translate(
          'settings.pipelines.unavailable',
          'Workstream pipelines are not available on this host.'
        )}
      </div>
    )
  }
  if (loadError) {
    return (
      <div
        role="alert"
        className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive"
      >
        {loadError}
      </div>
    )
  }

  return (
    <div className="space-y-5" data-slot="pipelines-settings-section">
      <div className="flex flex-wrap items-center gap-2 border-b border-border pb-3">
        {libraryEvaluation.entries.length > 0 ? (
          <Tabs value={activeEntry?.id ?? ''} onValueChange={selectPipeline}>
            <TabsList
              aria-label={translate('settings.pipelines.tabsLabel', 'Pipelines')}
              className="flex-wrap"
            >
              {libraryEvaluation.entries.map((entry) => (
                <TabsTrigger key={entry.id} value={entry.id}>
                  <span className="text-xs">{entry.definition?.name.trim() || entry.id}</span>
                  {(entry.definition?.defaultFor ?? []).map((kind) => (
                    <Badge key={kind} variant="outline" className="h-4">
                      <span className="font-mono text-3xs">{kind}</span>
                    </Badge>
                  ))}
                  {!entry.valid || entry.issues.length > 0 ? (
                    <span
                      className="size-1.5 rounded-full bg-destructive"
                      aria-label={translate('settings.pipelines.pipelineHasErrors', 'has errors')}
                    />
                  ) : null}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        ) : null}

        <Button type="button" variant="outline" size="sm" onClick={() => setNewModalOpen(true)}>
          <Plus className="size-3.5" />
          {translate('settings.pipelines.newPipeline', 'New pipeline')}
        </Button>

        <div className="ml-auto flex items-center gap-2">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={editorMode}
            aria-label={translate('settings.pipelines.editorMode', 'Editor view')}
            onValueChange={(value) => {
              if (value === 'form' || value === 'yaml') {
                setEditorMode(value)
                if (value === 'form' && activeEntry) {
                  const parsed = parsePipelineYaml(activeEntry.id, draftYaml)
                  setDraftDef(
                    parsed.definition ??
                      salvageEditablePipelineDefinition(activeEntry.id, draftYaml)
                  )
                }
              }
            }}
          >
            <ToggleGroupItem value="form">
              {translate('settings.pipelines.viewForm', 'Form')}
            </ToggleGroupItem>
            <ToggleGroupItem value="yaml">
              {translate('settings.pipelines.viewYaml', 'YAML')}
            </ToggleGroupItem>
          </ToggleGroup>
          {isDirty ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => activeEntry && loadEntryIntoDraft(activeEntry)}
            >
              {translate('settings.pipelines.discard', 'Discard changes')}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={!activeEntry || !isDirty || liveIssues.length > 0 || saving}
            onClick={() => void handleSave()}
          >
            {saving
              ? translate('settings.pipelines.saving', 'Saving…')
              : translate('settings.pipelines.save', 'Save')}
          </Button>
        </div>
      </div>

      {activeEntry ? (
        <>
          {liveIssues.length > 0 ? (
            <div
              role="alert"
              data-slot="pipeline-validation-banner"
              className="flex items-start gap-2.5 rounded-lg border border-destructive/50 bg-destructive/10 px-3.5 py-2.5 text-xs text-foreground"
            >
              <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" />
              <div className="space-y-1">
                <p className="font-medium">
                  <span className="font-semibold text-destructive">
                    {fileNameForEntry(activeEntry)}
                    {translate(
                      'auto.components.settings.pipelines.PipelinesSettingsSection.12c601decb',
                      ' has '
                    )}
                    {liveIssues.length}{' '}
                    {liveIssues.length === 1
                      ? translate(
                          'auto.components.settings.pipelines.PipelinesSettingsSection.3d98117bc8',
                          'error'
                        )
                      : translate(
                          'auto.components.settings.pipelines.PipelinesSettingsSection.e3797760a5',
                          'errors'
                        )}
                    .
                  </span>{' '}
                  {liveIssues
                    .map((issue) => formatIssueLine(issue, draftDef?.stages ?? []))
                    .join(' ')}
                </p>
                <p className="text-muted-foreground">
                  {translate(
                    'settings.pipelines.invalidNote',
                    "This pipeline can't be picked for new workstreams until it's fixed. Running workstreams keep their own copy and aren't affected."
                  )}
                </p>
              </div>
            </div>
          ) : null}
          {saveError ? (
            <div
              role="alert"
              className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {saveError}
            </div>
          ) : null}

          {draftDef ? (
            <PipelineMetadataForm
              definition={draftDef}
              filePath={activeEntry.filePath}
              onChange={applyDefinitionEdit}
            />
          ) : null}

          {editorMode === 'yaml' ? (
            <div className="space-y-2">
              <PipelineYamlEditor
                value={draftYaml}
                ariaLabel={fileNameForEntry(activeEntry)}
                onChange={handleYamlChange}
              />
              <p className="text-xs text-muted-foreground">
                {translate(
                  'settings.pipelines.yamlHint',
                  'Same file as the form. Edits made here or by hand in the file stay in sync.'
                )}
              </p>
            </div>
          ) : draftDef ? (
            <PipelineCanvas
              stages={draftDef.stages}
              selectedStageId={selectedStageId}
              issuesByStage={issuesByStage}
              onSelectStage={(stageId, tab) => {
                setSelectedStageId(stageId)
                setPopoverTab(tab)
                setPopoverOpen(true)
              }}
              onAddStage={handleAddStage}
              onMoveSelectedStage={(direction) =>
                selectedStageIndex !== -1 && handleMoveStage(selectedStageIndex, direction)
              }
              onRemoveSelectedStage={() =>
                selectedStageIndex !== -1 && handleDeleteStage(selectedStageIndex)
              }
            >
              {popoverOpen && selectedStage ? (
                <StageEditorPopover
                  stage={selectedStage}
                  stageIndex={selectedStageIndex}
                  totalStages={draftDef.stages.length}
                  earlierStages={draftDef.stages.slice(0, selectedStageIndex)}
                  issues={issuesByStage.get(selectedStage.id) ?? []}
                  activeTab={popoverTab}
                  availableSkills={availableSkills}
                  onTabChange={setPopoverTab}
                  onChange={(nextStage) => {
                    const nextStages = [...draftDef.stages]
                    nextStages[selectedStageIndex] = nextStage
                    applyDefinitionEdit({ ...draftDef, stages: nextStages })
                    if (nextStage.id !== selectedStageId) {
                      setSelectedStageId(nextStage.id)
                    }
                  }}
                  onMoveStage={(direction) => handleMoveStage(selectedStageIndex, direction)}
                  onDuplicateStage={() => handleDuplicateStage(selectedStageIndex)}
                  onDeleteStage={() => handleDeleteStage(selectedStageIndex)}
                  onClose={() => setPopoverOpen(false)}
                />
              ) : null}
            </PipelineCanvas>
          ) : (
            <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-border bg-muted/20 p-6 text-sm text-muted-foreground">
              <p>
                {translate(
                  'settings.pipelines.unparseableFormFallback',
                  'The YAML file has syntax errors that prevent rendering the canvas.'
                )}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setEditorMode('yaml')}
              >
                {translate('settings.pipelines.switchToYaml', 'Edit in YAML view')}
              </Button>
            </div>
          )}
        </>
      ) : (
        <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-border bg-muted/20 p-6 text-sm text-muted-foreground">
          <p>{translate('settings.pipelines.empty', 'No pipelines in this profile yet.')}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => setNewModalOpen(true)}>
            <Plus className="size-3.5" />
            {translate('settings.pipelines.newPipeline', 'New pipeline')}
          </Button>
        </div>
      )}

      {newModalOpen ? (
        <NewPipelineDialog open onOpenChange={setNewModalOpen} onCreated={reloadLibrary} />
      ) : null}
    </div>
  )
}
