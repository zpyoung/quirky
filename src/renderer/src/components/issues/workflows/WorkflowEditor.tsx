import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import {
  issueWorkflowsGet,
  issueWorkflowsMatches,
  issueWorkflowsRestoreFile,
  issueWorkflowsSave
} from '@/runtime/runtime-issue-workflows-client'
import { useAppStore } from '@/store'
import type {
  WorkflowDetail,
  WorkflowDryRun
} from '../../../../../shared/issues/workflows/workflow-run-types'
import type { WorkflowDefinition } from '../../../../../shared/issues/workflows/workflow-types'
import { serializeWorkflow } from '../../../../../shared/issues/workflows/workflow-yaml'
import { FlowYamlEditor, type FlowYamlMarker } from '../../flow-canvas/FlowYamlEditor'
import { workflowSelectedStepId, workflowSelectionKeyOfStep } from './workflow-canvas-layout'
import { mergeWorkflowProblems, useHostProblems, useWorkflowDraft } from './workflow-editor-draft'
import {
  NEW_WORKFLOW_ID,
  WORKFLOW_TRIGGER_ID,
  insertStepOnEdge,
  primaryEdgeOf,
  type WorkflowEdgeRef,
  type WorkflowPaletteKind
} from './workflow-editor-model'
import { useWorkflowEditorTarget, type WorkflowEditorTarget } from './workflow-editor-target'
import { WorkflowCanvas } from './WorkflowCanvas'
import { WorkflowEditorHeader, type WorkflowEditorMode } from './WorkflowEditorHeader'
import { WorkflowEditorNotices } from './WorkflowEditorNotices'
import { WorkflowNodePalette } from './WorkflowNodePalette'
import { WorkflowHostScopeProvider, type WorkflowHostScope } from './workflow-editor-step-fields'
import { WorkflowStepInspector } from './WorkflowStepInspector'
import { WorkflowTestPanel } from './WorkflowTestPanel'
import { WorkflowTriggerInspector, type WorkflowMatchPreview } from './WorkflowTriggerInspector'

export type WorkflowEditorProps = {
  targetKey: string
  /** Slug of the workflow to edit; null starts a new one. */
  workflow: string | null
  /** Unsaved draft text for a new workflow, such as a starter template. */
  initialYaml?: string
  onClose: () => void
  onOpenReview: (workflow: string) => void
  /** Opens the Run on these dialog for the saved workflow. */
  onRunOnThese?: (workflow: string) => void
  onSaved?: (workflow: string) => void
}

function blankWorkflowYaml(): string {
  const definition: WorkflowDefinition = {
    id: NEW_WORKFLOW_ID,
    name: translate('issues.workflows.editor.newName', 'New workflow'),
    claimsIssue: true,
    approval: 'ask',
    maxActive: 1,
    trigger: { type: 'issue', match: {}, acceptAutomationFiled: false },
    start: 'tell-me',
    steps: { 'tell-me': { type: 'notify', to: ['desktop'], next: 'end' } }
  }
  return serializeWorkflow(definition)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type BodyProps = WorkflowEditorProps & {
  host: WorkflowEditorTarget
  initialDetail: WorkflowDetail | null
}

function WorkflowEditorBody({
  targetKey,
  initialYaml,
  initialDetail,
  host,
  onClose,
  onOpenReview,
  onRunOnThese,
  onSaved
}: BodyProps): React.JSX.Element {
  const { client, target } = host
  const refreshWorkflows = useAppStore((state) => state.refreshIssueWorkflowsTarget)
  const hostMaxActive = useAppStore(
    (state) => state.issueWorkflowsTargets[targetKey]?.settings?.hostMaxActive ?? null
  )
  const [detail, setDetail] = useState(initialDetail)
  const slug = detail?.slug ?? null
  const [baseYaml, setBaseYaml] = useState(
    () => initialDetail?.yaml ?? initialYaml ?? blankWorkflowYaml()
  )
  const draft = useWorkflowDraft(slug, baseYaml)
  const [mode, setMode] = useState<WorkflowEditorMode>(
    initialDetail?.fileState === 'invalid' ? 'yaml' : 'visual'
  )
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [testing, setTesting] = useState(false)
  const [path, setPath] = useState<WorkflowDryRun['path'] | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [proposedRev, setProposedRev] = useState<number | null>(null)
  const [diff, setDiff] = useState<{ live: string } | null>(null)
  const [matches, setMatches] = useState<WorkflowMatchPreview>({ state: 'unsaved' })

  const { definition } = draft
  const projectKey = target.project
  const hostScope = useMemo<WorkflowHostScope>(() => ({ client, projectKey }), [client, projectKey])
  const yamlFileName = `${draft.id}.yaml`
  const liveRev = detail?.liveRev ?? null
  const isNew = detail === null

  const hostCheck = useHostProblems({
    client,
    target,
    workflow: draft.id,
    yaml: draft.yaml,
    enabled: draft.evaluation.definition !== null
  })
  const problems = useMemo(
    () => mergeWorkflowProblems(draft.evaluation.problems, hostCheck.problems),
    [draft.evaluation.problems, hostCheck.problems]
  )
  const alsoRunsProblem = problems.find((problem) => problem.code === 'also_runs_starts_work')
  const otherProblems = problems.filter((problem) => problem.code !== 'also_runs_starts_work')
  const problemStepIds = useMemo(
    () => new Set(problems.flatMap((problem) => (problem.stepId ? [problem.stepId] : []))),
    [problems]
  )
  const markers = useMemo<FlowYamlMarker[]>(
    () =>
      problems.flatMap((problem) =>
        problem.line === undefined
          ? []
          : [{ line: problem.line, column: problem.column, message: problem.message }]
      ),
    [problems]
  )
  const canSave =
    (draft.isDirty || isNew) && problems.length === 0 && !hostCheck.checking && !saving

  const selectedStepId = workflowSelectedStepId(selectedId)
  const inspectorTrigger = selectedId === WORKFLOW_TRIGGER_ID
  useEffect(() => {
    if (!slug || liveRev === null || !inspectorTrigger || testing) {
      return undefined
    }
    let cancelled = false
    setMatches({ state: 'loading' })
    issueWorkflowsMatches(client, { target, workflow: slug })
      .then((result) => {
        if (!cancelled) {
          setMatches({ state: 'ready', count: result.issues.length })
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMatches({ state: 'failed' })
        }
      })
    return () => {
      cancelled = true
    }
  }, [client, target, slug, liveRev, inspectorTrigger, testing])

  const latestYaml = useRef(draft.yaml)
  latestYaml.current = draft.yaml

  /** `submitted` is the text the host saw; a draft that moved on since stays dirty against the new base. */
  const adoptDetail = useCallback(
    (next: WorkflowDetail, submitted: string | null = null): void => {
      setDetail(next)
      setBaseYaml(next.yaml)
      if (submitted === null || latestYaml.current === submitted) {
        draft.reset(next.yaml)
      }
    },
    [draft]
  )

  const handleSave = async (): Promise<void> => {
    const submitted = draft.yaml
    setSaving(true)
    setSaveError(null)
    setProposedRev(null)
    try {
      const result = await issueWorkflowsSave(client, {
        target,
        ...(slug ? { workflow: slug } : {}),
        yaml: submitted,
        ...(liveRev === null ? {} : { ifRevision: liveRev })
      })
      if (result.status === 'saved') {
        adoptDetail(result.workflow, submitted)
      } else {
        setDetail(result.workflow)
        setProposedRev(result.proposedRev)
        if (latestYaml.current === submitted) {
          draft.reset(submitted)
        }
      }
      void refreshWorkflows(targetKey)
      onSaved?.(result.workflow.slug)
    } catch (error) {
      setSaveError(errorText(error))
    } finally {
      setSaving(false)
    }
  }

  const handleRestoreFile = async (): Promise<void> => {
    if (!slug) {
      return
    }
    try {
      const result = await issueWorkflowsRestoreFile(client, { target, workflow: slug })
      adoptDetail(result.workflow)
      setDiff(null)
      void refreshWorkflows(targetKey)
    } catch (error) {
      setSaveError(errorText(error))
    }
  }

  const handleToggleDiff = async (): Promise<void> => {
    if (diff) {
      setDiff(null)
      return
    }
    if (!slug || liveRev === null) {
      return
    }
    try {
      const live = await issueWorkflowsGet(client, { target, workflow: slug, rev: liveRev })
      setDiff({ live: live.workflow.yaml })
    } catch (error) {
      setSaveError(errorText(error))
    }
  }

  const handleModeChange = (next: WorkflowEditorMode): void => {
    setMode(next)
    setSelectedId(null)
  }

  const handleInsert = (edge: WorkflowEdgeRef, kind: WorkflowPaletteKind): void => {
    if (!definition) {
      return
    }
    const inserted = insertStepOnEdge(definition, edge, kind)
    draft.applyDefinitionEdit(inserted.definition)
    setSelectedId(workflowSelectionKeyOfStep(inserted.stepId))
  }

  const handleToggleTest = (): void => {
    setTesting((current) => !current)
    setSelectedId(null)
    setPath(null)
  }

  const handleExitTest = useCallback((): void => {
    setTesting(false)
    setPath(null)
  }, [])

  const dock = (() => {
    if (!definition) {
      return null
    }
    if (testing) {
      return (
        <WorkflowTestPanel
          client={client}
          target={target}
          workflow={draft.id}
          yaml={draft.yaml}
          definition={definition}
          issues={host.issues}
          onPath={setPath}
          onClose={handleExitTest}
        />
      )
    }
    if (selectedId === WORKFLOW_TRIGGER_ID) {
      return (
        <WorkflowTriggerInspector
          definition={definition}
          hostMaxActive={hostMaxActive}
          showBranchGuard={!host.isFolderProject}
          matches={matches}
          onChange={draft.applyDefinitionEdit}
          onRunOnThese={slug && onRunOnThese ? () => onRunOnThese(slug) : undefined}
          onClose={() => setSelectedId(null)}
        />
      )
    }
    if (selectedStepId && definition.steps[selectedStepId]) {
      return (
        <WorkflowStepInspector
          key={selectedStepId}
          definition={definition}
          stepId={selectedStepId}
          problems={problems.filter((problem) => problem.stepId === selectedStepId)}
          onChange={draft.applyDefinitionEdit}
          onRenamed={(renamed) => setSelectedId(workflowSelectionKeyOfStep(renamed))}
          onClose={() => setSelectedId(null)}
        />
      )
    }
    return null
  })()

  const notices = (
    <WorkflowEditorNotices
      detail={detail}
      liveRev={liveRev}
      proposedRev={proposedRev}
      diffLive={diff?.live ?? null}
      alsoRunsProblem={alsoRunsProblem ?? null}
      otherProblems={otherProblems}
      saveError={saveError}
      onToggleDiff={() => void handleToggleDiff()}
      onRestoreFile={() => void handleRestoreFile()}
      onOpenReview={onOpenReview}
    />
  )

  const toolbar = definition ? (
    <WorkflowNodePalette
      claimsIssue={definition.claimsIssue}
      onPick={(kind) => handleInsert(primaryEdgeOf(definition, selectedStepId), kind)}
    >
      <Button type="button" variant="outline" size="xs">
        <Plus className="size-3" />
        {translate('issues.workflows.editor.addStep', 'Step')}
      </Button>
    </WorkflowNodePalette>
  ) : null

  return (
    <WorkflowHostScopeProvider value={hostScope}>
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-4" data-slot="workflow-editor">
        <WorkflowEditorHeader
          name={definition?.name ?? null}
          claimsIssue={definition?.claimsIssue ?? null}
          liveRev={liveRev}
          mode={mode}
          testing={testing}
          isDirty={draft.isDirty}
          canSave={canSave}
          saving={saving}
          canTest={draft.evaluation.definition !== null}
          onNameChange={(name) => definition && draft.applyDefinitionEdit({ ...definition, name })}
          onClaimsIssueChange={(claimsIssue) =>
            definition && draft.applyDefinitionEdit({ ...definition, claimsIssue })
          }
          onModeChange={handleModeChange}
          onToggleTest={handleToggleTest}
          onDiscard={() => draft.reset(baseYaml)}
          onSave={() => void handleSave()}
          onCancel={onClose}
        />
        {notices}
        {mode === 'yaml' && !testing ? (
          <div className="space-y-2">
            <FlowYamlEditor
              value={draft.yaml}
              ariaLabel={yamlFileName}
              slot="workflow-yaml-editor"
              markers={markers}
              onChange={draft.setYaml}
            />
            <p className="text-xs text-muted-foreground">
              {translate(
                'issues.workflows.editor.yamlHint',
                'Same file as the Visual view. Edits here or by hand in the file stay in sync.'
              )}
            </p>
          </div>
        ) : definition ? (
          <WorkflowCanvas
            definition={definition}
            selectedNodeId={selectedId}
            problemStepIds={problemStepIds}
            path={testing ? path : null}
            readOnly={testing}
            showBranchGuard={!host.isFolderProject}
            claimsIssue={definition.claimsIssue}
            onSelectNode={testing ? undefined : setSelectedId}
            onInsertStep={handleInsert}
            toolbar={toolbar}
            dock={dock}
          />
        ) : (
          <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-border bg-muted/20 p-6 text-sm text-muted-foreground">
            <p>
              {translate(
                'issues.workflows.editor.unreadable',
                'The file has problems that prevent drawing the canvas.'
              )}
            </p>
            <Button type="button" variant="outline" size="sm" onClick={() => setMode('yaml')}>
              {translate('issues.workflows.editor.editInYaml', 'Edit in YAML view')}
            </Button>
          </div>
        )}
      </div>
    </WorkflowHostScopeProvider>
  )
}

type LoadedWorkflow = { workflow: string; detail: WorkflowDetail | null; error: string | null }

/** Editor for one workflow: a Visual canvas and a YAML view over the same draft, with Save blocked while it has problems. */
export function WorkflowEditor(props: WorkflowEditorProps): React.JSX.Element {
  const host = useWorkflowEditorTarget(props.targetKey)
  const { workflow } = props
  const client = host?.client
  const target = host?.target
  const [fetched, setFetched] = useState<LoadedWorkflow | null>(null)

  useEffect(() => {
    if (workflow === null || !client || !target) {
      return undefined
    }
    let cancelled = false
    issueWorkflowsGet(client, { target, workflow })
      .then((result) => {
        if (!cancelled) {
          setFetched({ workflow, detail: result.workflow, error: null })
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setFetched({ workflow, detail: null, error: errorText(error) })
        }
      })
    return () => {
      cancelled = true
    }
  }, [client, target, workflow])

  if (!host) {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        {translate('issues.workflows.editor.closed', 'This Issues view was closed.')}
      </p>
    )
  }
  const ready = workflow === null || fetched?.workflow === workflow
  if (!ready) {
    return (
      <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {translate('issues.workflows.editor.loading', 'Loading the workflow…')}
      </div>
    )
  }
  if (workflow !== null && fetched?.error) {
    return (
      <p role="alert" className="p-4 text-sm text-destructive">
        {fetched.error}
      </p>
    )
  }
  return (
    <WorkflowEditorBody
      key={workflow ?? 'new'}
      {...props}
      host={host}
      initialDetail={workflow === null ? null : (fetched?.detail ?? null)}
    />
  )
}
