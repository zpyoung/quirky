import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, Loader2, Plus } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { getWorkstreamsBridge } from '@/fork-workstreams/workstreams-bridge-access'
import { useActiveSkillDiscoveryRuntimeTarget } from '@/hooks/use-active-skill-discovery-runtime-target'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { discoverSkillsForRuntimeTarget } from '@/runtime/runtime-skills-client'
import { applyPipelinePatchToYaml, isValidPipelineId, parsePipelineYaml, validatePipelineDefinition, validatePipelineLibrary } from '../../../../../shared/fork-workstreams/pipeline-yaml'
import { DEFAULT_STAGE_LIMITS } from '../../../../../shared/fork-workstreams/workstream-pipeline-schema'
import type { PipelineDefinition, PipelineLibraryEntry, PipelineStage, PipelineStarterKind, PipelineValidationIssue } from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import { ISSUE_KINDS, type IssueKind } from '../../../../../shared/issues/issue-types'
import { PipelineCanvas } from './PipelineCanvas'
import { PipelineYamlEditor, salvageEditablePipelineDefinition } from './PipelineYamlEditor'
import { StageEditorPopover, type StagePopoverTab } from './StageEditorPopover'

type EditorMode = 'form' | 'yaml'

const STARTERS: readonly { kind: PipelineStarterKind; title: string; description: string; defaultName: string }[] = [
  { kind: 'feature', title: 'Feature', description: 'Brainstorm, tech spec, implement, simplify, review, draft PR', defaultName: 'Feature copy' },
  { kind: 'bug-fix', title: 'Bug fix', description: 'Reproduce, fix, simplify, review, draft PR', defaultName: 'Bug fix copy' },
  { kind: 'blank', title: 'Blank', description: 'One empty stage', defaultName: 'Custom' }
]

function fileNameForEntry(entry: PipelineLibraryEntry): string {
  const normalized = entry.filePath.replace(/\\/g, '/')
  const lastSlash = normalized.lastIndexOf('/')
  return (lastSlash === -1 ? normalized : normalized.slice(lastSlash + 1)) || `${entry.id}.yaml`
}

function formatIssueLine(issue: PipelineValidationIssue, stages: readonly PipelineStage[]): string {
  if (issue.stageId) {
    const idx = stages.findIndex((stage) => stage.id === issue.stageId)
    const stageName = idx !== -1 ? stages[idx].name || issue.stageId : issue.stageId
    const stageLabel = idx !== -1 ? `Stage ${idx + 1} · ${stageName}` : stageName
    return `${stageLabel} · ${issue.tab ?? 'stage'}: ${issue.message}`
  }
  return `${issue.tab ?? 'meta'}: ${issue.message}`
}

function slugifyPipelineId(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
}

function uniqueStageId(base: string, existing: readonly PipelineStage[]): string {
  const used = new Set(existing.map((stage) => stage.id))
  if (!used.has(base)) {
    return base
  }
  let suffix = 2
  while (used.has(`${base}-${suffix}`)) {
    suffix += 1
  }
  return `${base}-${suffix}`
}

function createEmptyStage(existing: readonly PipelineStage[]): PipelineStage {
  let index = existing.length + 1
  let candidate = `stage-${index}`
  const used = new Set(existing.map((stage) => stage.id))
  while (used.has(candidate)) {
    index += 1
    candidate = `stage-${index}`
  }
  return {
    id: candidate,
    name: `Stage ${index}`,
    skill: null,
    prompt: 'Describe what this stage should do.',
    interactive: false,
    cast: null,
    continueSession: false,
    gate: { kind: 'orchestrator' },
    rounds: null,
    inputs: [],
    outputs: [],
    handoffTemplate: null,
    handoffApproval: false,
    skipConditions: [],
    required: false,
    limits: { ...DEFAULT_STAGE_LIMITS }
  }
}

export function PipelinesSettingsSection(): React.JSX.Element {
  const runtimeTarget = useActiveSkillDiscoveryRuntimeTarget()
  const [entries, setEntries] = useState<PipelineLibraryEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [unavailable, setUnavailable] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selectedIdRef = useRef<string | null>(null)
  selectedIdRef.current = selectedId
  const [editorMode, setEditorMode] = useState<EditorMode>('form')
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
  const [starterKind, setStarterKind] = useState<PipelineStarterKind>('feature')
  const [newName, setNewName] = useState('Feature copy')
  const [newId, setNewId] = useState('feature-copy')
  const [idEditedManually, setIdEditedManually] = useState(false)
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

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
        const nextEntry = (targetId ? validated.find((item) => item.id === targetId) : undefined) ?? validated[0]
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
    if (!runtimeTarget) {
      return
    }
    let cancelled = false
    discoverSkillsForRuntimeTarget(runtimeTarget)
      .then((result) => {
        if (!cancelled) {
          setAvailableSkills(result.skills.map((skill) => skill.name))
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [runtimeTarget])

  const activeEntry = useMemo(() => entries.find((entry) => entry.id === selectedId) ?? entries[0] ?? null, [entries, selectedId])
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

  const libraryEvaluation = useMemo((): {
    entries: PipelineLibraryEntry[]
    activeIssues: PipelineValidationIssue[]
  } => {
    if (!activeEntry) {
      return { entries, activeIssues: [] }
    }
    const yamlParsed = parsePipelineYaml(activeEntry.id, draftYaml)
    let baseIssues: PipelineValidationIssue[]
    if ((editorMode === 'form' && draftDef) || (draftDef && yamlParsed.issues.length > 0)) {
      const domainIssues = validatePipelineDefinition(draftDef)
      const structuralIssues = yamlParsed.issues.filter((yamlIssue) => {
        if (yamlIssue.code === 'yaml_syntax' || yamlIssue.code === 'yaml_not_mapping') {
          return true
        }
        return !domainIssues.some((d) => d.stageId === yamlIssue.stageId && d.tab === yamlIssue.tab && d.field === yamlIssue.field)
      })
      baseIssues = [...domainIssues, ...structuralIssues]
    } else {
      baseIssues = yamlParsed.issues
    }
    const simulated = entries.map((entry) =>
      entry.id === activeEntry.id ? { ...entry, rawYaml: draftYaml, definition: draftDef, valid: baseIssues.length === 0, issues: baseIssues } : entry
    )
    const validatedLibrary = validatePipelineLibrary(simulated)
    const evaluatedActive = validatedLibrary.find((entry) => entry.id === activeEntry.id)
    return { entries: validatedLibrary, activeIssues: evaluatedActive?.issues ?? baseIssues }
  }, [activeEntry, draftDef, draftYaml, editorMode, entries])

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

  const selectedStageIndex = useMemo(() => (draftDef ? draftDef.stages.findIndex((s) => s.id === selectedStageId) : -1), [draftDef, selectedStageId])
  const selectedStage = draftDef && selectedStageIndex !== -1 ? draftDef.stages[selectedStageIndex] : null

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
      setEntries((current) => validatePipelineLibrary(current.map((e) => (e.id === result.pipeline.id ? result.pipeline : e))))
      loadEntryIntoDraft(result.pipeline)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  const handleOpenNewModal = (): void => {
    setStarterKind('feature')
    setNewName('Feature copy')
    setNewId('feature-copy')
    setIdEditedManually(false)
    setCreateError(null)
    setNewModalOpen(true)
  }

  const handleCreatePipeline = async (event: React.SyntheticEvent): Promise<void> => {
    event.preventDefault()
    const bridge = getWorkstreamsBridge()
    if (!bridge || typeof bridge.pipelineCreate !== 'function') {
      return
    }
    const trimmedName = newName.trim()
    const trimmedId = newId.trim()
    if (!trimmedName) {
      setCreateError(translate('settings.pipelines.create.nameRequired', 'Pipeline name is required.'))
      return
    }
    if (!isValidPipelineId(trimmedId)) {
      setCreateError(translate('settings.pipelines.create.invalidId', 'ID must start with a lowercase letter or digit and use only lowercase letters, digits, _ or -.'))
      return
    }
    setCreating(true)
    setCreateError(null)
    try {
      const result = await bridge.pipelineCreate({ id: trimmedId, name: trimmedName, starter: starterKind })
      setNewModalOpen(false)
      await reloadLibrary(result.pipeline.id)
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : String(error))
    } finally {
      setCreating(false)
    }
  }

  const toggleIssueKind = (kind: IssueKind): void => {
    if (!draftDef) {
      return
    }
    const exists = draftDef.defaultFor.includes(kind)
    applyDefinitionEdit({ ...draftDef, defaultFor: exists ? draftDef.defaultFor.filter((item) => item !== kind) : [...draftDef.defaultFor, kind] })
  }

  const handleAddStage = (): void => {
    if (!draftDef) {
      return
    }
    const newStage = createEmptyStage(draftDef.stages)
    const insertAt = selectedStageIndex !== -1 ? selectedStageIndex + 1 : draftDef.stages.length
    applyDefinitionEdit({ ...draftDef, stages: [...draftDef.stages.slice(0, insertAt), newStage, ...draftDef.stages.slice(insertAt)] })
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
    applyDefinitionEdit({ ...draftDef, stages: [...draftDef.stages.slice(0, stageIndex + 1), cloned, ...draftDef.stages.slice(stageIndex + 1)] })
    setSelectedStageId(copyId)
  }

  const handleDeleteStage = (stageIndex: number): void => {
    if (!draftDef || draftDef.stages.length <= 1) {
      return
    }
    const removed = draftDef.stages[stageIndex]
    applyDefinitionEdit({ ...draftDef, stages: draftDef.stages.filter((_, index) => index !== stageIndex) })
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
        {translate('settings.pipelines.unavailable', 'Workstream pipelines are not available on this host.')}
      </div>
    )
  }
  if (loadError) {
    return <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">{loadError}</div>
  }

  return (
    <div className="space-y-5" data-slot="pipelines-settings-section">
      <div className="flex flex-wrap items-center gap-2 border-b border-border pb-3">
        {libraryEvaluation.entries.length > 0 ? (
          <Tabs value={activeEntry?.id ?? ''} onValueChange={selectPipeline}>
            <TabsList aria-label={translate('settings.pipelines.tabsLabel', 'Pipelines')} className="flex-wrap">
              {libraryEvaluation.entries.map((entry) => (
                <TabsTrigger key={entry.id} value={entry.id}>
                  <span className="text-xs">{entry.definition?.name.trim() || entry.id}</span>
                  {(entry.definition?.defaultFor ?? []).map((kind) => (
                    <Badge key={kind} variant="outline" className="h-4"><span className="font-mono text-3xs">{kind}</span></Badge>
                  ))}
                  {!entry.valid || entry.issues.length > 0 ? (
                    <span className="size-1.5 rounded-full bg-destructive" aria-label={translate('settings.pipelines.pipelineHasErrors', 'has errors')} />
                  ) : null}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        ) : null}

        <Button type="button" variant="outline" size="sm" onClick={handleOpenNewModal}>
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
                  setDraftDef(parsed.definition ?? salvageEditablePipelineDefinition(activeEntry.id, draftYaml))
                }
              }
            }}
          >
            <ToggleGroupItem value="form">{translate('settings.pipelines.viewForm', 'Form')}</ToggleGroupItem>
            <ToggleGroupItem value="yaml">{translate('settings.pipelines.viewYaml', 'YAML')}</ToggleGroupItem>
          </ToggleGroup>
          {isDirty ? (
            <Button type="button" variant="outline" size="sm" onClick={() => activeEntry && loadEntryIntoDraft(activeEntry)}>
              {translate('settings.pipelines.discard', 'Discard changes')}
            </Button>
          ) : null}
          <Button type="button" variant="default" size="sm" disabled={!activeEntry || !isDirty || liveIssues.length > 0 || saving} onClick={() => void handleSave()}>
            {saving ? translate('settings.pipelines.saving', 'Saving…') : translate('settings.pipelines.save', 'Save')}
          </Button>
        </div>
      </div>

      {activeEntry ? (
        <>
          {liveIssues.length > 0 ? (
            <div role="alert" data-slot="pipeline-validation-banner" className="flex items-start gap-2.5 rounded-lg border border-destructive/50 bg-destructive/10 px-3.5 py-2.5 text-xs text-foreground">
              <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" />
              <div className="space-y-1">
                <p className="font-medium">
                  <span className="font-semibold text-destructive">
                    {fileNameForEntry(activeEntry)} has {liveIssues.length} {liveIssues.length === 1 ? 'error' : 'errors'}.
                  </span>{' '}
                  {liveIssues.map((issue) => formatIssueLine(issue, draftDef?.stages ?? [])).join(' ')}
                </p>
                <p className="text-muted-foreground">
                  {translate('settings.pipelines.invalidNote', "This pipeline can't be picked for new workstreams until it's fixed. Running workstreams keep their own copy and aren't affected.")}
                </p>
              </div>
            </div>
          ) : null}
          {saveError ? <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">{saveError}</div> : null}

          {draftDef ? (
            <div data-slot="pipeline-meta" className="grid grid-cols-1 gap-4 rounded-lg border border-border/70 bg-muted/20 p-4 md:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="pipeline-meta-name">{translate('settings.pipelines.meta.name', 'Name')}</Label>
                <Input id="pipeline-meta-name" aria-label={translate('settings.pipelines.meta.name', 'Name')} value={draftDef.name} placeholder={translate('settings.pipelines.meta.namePlaceholder', 'e.g. Hotfix')} onChange={(event) => applyDefinitionEdit({ ...draftDef, name: event.target.value })} />
                <p className="truncate font-mono text-2xs text-muted-foreground">{activeEntry.filePath}</p>
              </div>
              <div className="space-y-1.5">
                <Label>{translate('settings.pipelines.meta.defaultFor', 'Default for issue kinds')}</Label>
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {ISSUE_KINDS.map((kind) => {
                    const active = draftDef.defaultFor.includes(kind)
                    return (
                      <Button key={kind} type="button" size="xs" variant={active ? 'default' : 'outline'} aria-pressed={active} data-issue-kind={kind} onClick={() => toggleIssueKind(kind)}>
                        <span className="font-mono">{kind}</span>
                      </Button>
                    )
                  })}
                </div>
                <p className="text-2xs text-muted-foreground">{translate('settings.pipelines.meta.defaultForDescription', 'Preselected in New workstream for these kinds. One pipeline per kind.')}</p>
              </div>
              <div className="space-y-1.5 md:col-span-2">
                <Label htmlFor="pipeline-meta-description">{translate('settings.pipelines.meta.description', 'Description')}</Label>
                <Input id="pipeline-meta-description" aria-label={translate('settings.pipelines.meta.description', 'Description')} value={draftDef.description} placeholder={translate('settings.pipelines.meta.descriptionPlaceholder', 'Short summary of when to use this pipeline')} onChange={(event) => applyDefinitionEdit({ ...draftDef, description: event.target.value })} />
              </div>
            </div>
          ) : null}

          {editorMode === 'yaml' ? (
            <div className="space-y-2">
              <PipelineYamlEditor value={draftYaml} ariaLabel={fileNameForEntry(activeEntry)} onChange={handleYamlChange} />
              <p className="text-xs text-muted-foreground">{translate('settings.pipelines.yamlHint', 'Same file as the form. Edits made here or by hand in the file stay in sync.')}</p>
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
              onMoveSelectedStage={(direction) => selectedStageIndex !== -1 && handleMoveStage(selectedStageIndex, direction)}
              onRemoveSelectedStage={() => selectedStageIndex !== -1 && handleDeleteStage(selectedStageIndex)}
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
              <p>{translate('settings.pipelines.unparseableFormFallback', 'The YAML file has syntax errors that prevent rendering the canvas.')}</p>
              <Button type="button" variant="outline" size="sm" onClick={() => setEditorMode('yaml')}>
                {translate('settings.pipelines.switchToYaml', 'Edit in YAML view')}
              </Button>
            </div>
          )}
        </>
      ) : (
        <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-border bg-muted/20 p-6 text-sm text-muted-foreground">
          <p>{translate('settings.pipelines.empty', 'No pipelines in this profile yet.')}</p>
          <Button type="button" variant="outline" size="sm" onClick={handleOpenNewModal}>
            <Plus className="size-3.5" />
            {translate('settings.pipelines.newPipeline', 'New pipeline')}
          </Button>
        </div>
      )}

      <Dialog open={newModalOpen} onOpenChange={setNewModalOpen}>
        <DialogContent className="sm:max-w-lg">
          <form onSubmit={(event) => void handleCreatePipeline(event)} className="space-y-4">
            <DialogHeader>
              <DialogTitle>{translate('settings.pipelines.create.title', 'New pipeline')}</DialogTitle>
              <DialogDescription>{translate('settings.pipelines.create.description', 'Start from a built-in template or a blank stage.')}</DialogDescription>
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
                      className={cn('rounded-lg border p-3 text-left transition-colors', pressed ? 'border-primary bg-primary/10 ring-1 ring-primary' : 'border-border bg-card hover:bg-accent/50')}
                    >
                      <div className="text-xs font-semibold text-foreground">{translate(`settings.pipelines.starter.${starter.kind}`, starter.title)}</div>
                      <div className="mt-1 text-2xs text-muted-foreground">{translate(`settings.pipelines.starter.${starter.kind}.description`, starter.description)}</div>
                    </button>
                  )
                })}
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="new-pipeline-name">{translate('settings.pipelines.create.name', 'Name')}</Label>
                <Input id="new-pipeline-name" aria-label={translate('settings.pipelines.create.name', 'Name')} value={newName} onChange={(event) => { setNewName(event.target.value); if (!idEditedManually) { setNewId(slugifyPipelineId(event.target.value)) } }} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="new-pipeline-id">{translate('settings.pipelines.create.id', 'File ID')}</Label>
                <Input id="new-pipeline-id" aria-label={translate('settings.pipelines.create.id', 'File ID')} value={newId} onChange={(event) => { setIdEditedManually(true); setNewId(event.target.value) }} />
                <p className="font-mono text-2xs text-muted-foreground">{newId.trim() ? `${newId.trim()}.yaml` : 'untitled.yaml'}</p>
              </div>
            </div>
            {createError ? <p role="alert" className="text-xs text-destructive">{createError}</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setNewModalOpen(false)}>{translate('common.cancel', 'Cancel')}</Button>
              <Button type="submit" variant="default" disabled={creating}>{creating ? translate('settings.pipelines.create.creating', 'Creating…') : translate('settings.pipelines.create.submit', 'Create pipeline')}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
