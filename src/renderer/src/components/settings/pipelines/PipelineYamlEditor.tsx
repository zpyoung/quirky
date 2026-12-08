import React, { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import Editor, { type OnMount } from '@monaco-editor/react'
import type { editor } from 'monaco-editor'
import { parseDocument } from 'yaml'
import { z } from 'zod'
import { installMonacoEditorFindShortcut } from '@/components/editor/editor-shortcuts'
import { syncContentOnMount, syncContentUpdate } from '@/components/editor/monaco-content-sync'
import { monacoFindOptions } from '@/components/editor/monaco-find-options'
import { useDocumentDarkTheme } from '@/hooks/use-document-dark-theme'
import { computeEditorFontSize, resolveEditorFontFamily } from '@/lib/editor-font-zoom'
import { monacoThemeFor } from '@/lib/monaco-graphite-theme'
import '@/lib/monaco-setup'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import {
  CAST_RULE_VALUES,
  DEFAULT_STAGE_LIMITS,
  EVIDENCE_GATE_CHECK_VALUES
} from '../../../../../shared/fork-workstreams/workstream-pipeline-schema'
import type {
  PipelineDefinition,
  PipelineStage,
  RoundSide,
  StageCast,
  StageGate,
  StageLimits,
  StageRounds,
  StageSkipCondition
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import { ISSUE_KINDS } from '../../../../../shared/issues/issue-types'
import type { TuiAgent } from '../../../../../shared/tui-agent'
import { ALL_TUI_AGENTS } from '../../../../../shared/tui-agent-display-names'
import { openEnum, salvagingArray } from '../../../../../shared/zod-salvage'

export const PIPELINE_YAML_EDITOR_SLOT = 'pipeline-yaml-editor'

const editableAgentSchema = z.custom<TuiAgent>(
  (value): value is TuiAgent =>
    typeof value === 'string' && ALL_TUI_AGENTS.some((agent) => agent === value)
)
const editableCastSelectorSchema = z.discriminatedUnion('kind', [
  z.looseObject({
    kind: z.literal('agent'),
    agent: editableAgentSchema,
    model: z.string().optional(),
    effort: z.string().optional()
  }),
  z.looseObject({ kind: z.literal('rule'), rule: openEnum(CAST_RULE_VALUES, 'any') })
])
const editableCastSchema: z.ZodType<StageCast, unknown> = z.looseObject({
  primary: editableCastSelectorSchema,
  fallbacks: salvagingArray(editableCastSelectorSchema).default([])
})
const editableRoundSideSchema: z.ZodType<RoundSide, unknown> = z.looseObject({
  cast: editableCastSchema.nullable().catch(null),
  skill: z.string().nullable().catch(null),
  prompt: z.string().nullable().catch(null)
})
const editableGateSchema: z.ZodType<StageGate, unknown> = z
  .discriminatedUnion('kind', [
    z.looseObject({
      kind: z.literal('evidence'),
      check: openEnum(EVIDENCE_GATE_CHECK_VALUES, 'shell'),
      command: z.string().optional(),
      timeoutSeconds: z.number().catch(600),
      attempts: z.number().catch(3),
      failedTestPattern: z.string().optional()
    }),
    z.looseObject({ kind: z.literal('approval') }),
    z.looseObject({ kind: z.literal('reviewer') }),
    z.looseObject({ kind: z.literal('orchestrator') })
  ])
  .catch({ kind: 'orchestrator' })
const editableRoundsSchema: z.ZodType<StageRounds, unknown> = z.looseObject({
  mode: openEnum(['check-then-fix', 'single-agent'], 'check-then-fix'),
  max: z.number().catch(3),
  stopOnNoProgress: z.boolean().catch(true),
  check: editableRoundSideSchema.optional(),
  fix: z
    .looseObject({
      cast: editableCastSchema.nullable().catch(null),
      skill: z.string().nullable().catch(null),
      prompt: z.string().nullable().catch(null),
      continueSession: z.boolean().optional()
    })
    .optional(),
  agent: editableRoundSideSchema.optional()
})
const editableSkipSchema: z.ZodType<StageSkipCondition, unknown> = z.discriminatedUnion('kind', [
  z.looseObject({ kind: z.literal('diff-lines-lt'), lines: z.number() }),
  z.looseObject({ kind: z.literal('changed-files-match'), glob: z.string() }),
  z.looseObject({ kind: z.literal('workspace-kind'), value: z.literal('folder') }),
  z.looseObject({ kind: z.literal('shell'), command: z.string() })
])
const editableLimitsSchema: z.ZodType<StageLimits, unknown> = z.looseObject({
  softMinutes: z.number().catch(DEFAULT_STAGE_LIMITS.softMinutes),
  hardMinutes: z.number().catch(DEFAULT_STAGE_LIMITS.hardMinutes),
  idleMinutes: z.number().catch(DEFAULT_STAGE_LIMITS.idleMinutes),
  noProgressMinutes: z.number().catch(DEFAULT_STAGE_LIMITS.noProgressMinutes),
  relaunches: z.number().catch(DEFAULT_STAGE_LIMITS.relaunches)
})
const editableStageSchema: z.ZodType<PipelineStage, unknown> = z.looseObject({
  id: z.string().catch(''),
  name: z.string().catch(''),
  skill: z.string().nullable().catch(null),
  prompt: z.string().nullable().catch(null),
  interactive: z.boolean().catch(false),
  cast: editableCastSchema.nullable().catch(null),
  continueSession: z.boolean().catch(false),
  gate: editableGateSchema,
  rounds: editableRoundsSchema.nullable().catch(null),
  inputs: salvagingArray(z.looseObject({ stageId: z.string(), output: z.string() })).catch([]),
  outputs: salvagingArray(z.looseObject({ key: z.string(), path: z.string() })).catch([]),
  handoffTemplate: z.string().nullable().catch(null),
  handoffApproval: z.boolean().catch(false),
  skipConditions: salvagingArray(editableSkipSchema).catch([]),
  required: z.boolean().catch(false),
  limits: editableLimitsSchema.catch(() => ({ ...DEFAULT_STAGE_LIMITS }))
})
const editablePipelineSchema: z.ZodType<PipelineDefinition, unknown> = z.looseObject({
  id: z.string(),
  name: z.string().catch(''),
  description: z.string().catch(''),
  defaultFor: salvagingArray(z.enum(ISSUE_KINDS)).catch([]),
  stages: salvagingArray(editableStageSchema).catch([])
})

// Why: parsePipelineYaml returns definition: null on invalid files (e.g. attempts: 0).
// Salvaging at the YAML boundary preserves offending values so the canvas and popover edit them live.
export function salvageEditablePipelineDefinition(
  id: string,
  rawYaml: string
): PipelineDefinition | null {
  const doc = parseDocument(rawYaml)
  if (doc.errors.length > 0) {
    return null
  }
  const raw: unknown = doc.toJS()
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const parsed = editablePipelineSchema.safeParse({ ...raw, id })
  return parsed.success ? parsed.data : null
}

type PipelineYamlEditorProps = {
  value: string
  ariaLabel: string
  onChange: (value: string) => void
  className?: string
}

export function PipelineYamlEditor({
  value,
  ariaLabel,
  onChange,
  className
}: PipelineYamlEditorProps): React.JSX.Element {
  const settings = useAppStore((state) => state.settings)
  const editorFontZoomLevel = useAppStore((state) => state.editorFontZoomLevel)
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null)
  const contentRef = useRef(value)
  const lastSyncedContentRef = useRef(value)
  const isApplyingProgrammaticContentRef = useRef(false)

  const fontSize = computeEditorFontSize(settings?.terminalFontSize ?? 13, editorFontZoomLevel)
  const fontFamily = resolveEditorFontFamily(settings)
  const isDark = useDocumentDarkTheme()

  const options = useMemo<editor.IStandaloneEditorConstructionOptions>(
    () => ({
      ariaLabel,
      automaticLayout: true,
      contextmenu: true,
      dropIntoEditor: { enabled: false },
      find: monacoFindOptions,
      folding: true,
      fontFamily,
      fontSize,
      glyphMargin: false,
      insertSpaces: true,
      lineNumbers: 'on',
      minimap: { enabled: false },
      overviewRulerBorder: false,
      overviewRulerLanes: 0,
      padding: { top: 12, bottom: 12 },
      renderLineHighlight: 'line',
      scrollBeyondLastLine: false,
      scrollbar: {
        horizontalScrollbarSize: 8,
        verticalScrollbarSize: 8
      },
      stickyScroll: { enabled: false },
      tabSize: 2,
      wordWrap: 'off'
    }),
    [ariaLabel, fontFamily, fontSize]
  )

  const handleChange = useCallback(
    (nextValue: string | undefined) => {
      if (isApplyingProgrammaticContentRef.current) {
        return
      }
      const next = nextValue ?? ''
      lastSyncedContentRef.current = next
      onChange(next)
    },
    [onChange]
  )

  const handleMount = useCallback<OnMount>((editorInstance) => {
    editorRef.current = editorInstance
    const cleanupFindShortcut = installMonacoEditorFindShortcut(editorInstance)
    isApplyingProgrammaticContentRef.current = true
    try {
      if (syncContentOnMount(editorInstance, contentRef.current)) {
        lastSyncedContentRef.current = contentRef.current
      }
    } finally {
      isApplyingProgrammaticContentRef.current = false
    }
    editorInstance.onDidDispose(() => {
      cleanupFindShortcut()
      if (editorRef.current === editorInstance) {
        editorRef.current = null
      }
    })
  }, [])

  // Why: form edits and pipeline switches rewrite the YAML buffer while Monaco
  // stays mounted; sync via undoable model edits so Cmd+Z keeps working.
  useLayoutEffect(() => {
    contentRef.current = value
    const mountedEditor = editorRef.current
    if (!mountedEditor || lastSyncedContentRef.current === value) {
      return
    }
    isApplyingProgrammaticContentRef.current = true
    try {
      syncContentUpdate(mountedEditor, value)
      lastSyncedContentRef.current = value
    } finally {
      isApplyingProgrammaticContentRef.current = false
    }
  }, [value])

  return (
    <div
      data-slot={PIPELINE_YAML_EDITOR_SLOT}
      className={cn(
        'relative h-[560px] min-h-[420px] w-full overflow-hidden rounded-lg border border-border/70 bg-editor-surface',
        'focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50',
        className
      )}
    >
      <div className="absolute inset-0">
        <Editor
          height="100%"
          language="yaml"
          defaultValue={value}
          theme={monacoThemeFor(isDark)}
          onChange={handleChange}
          onMount={handleMount}
          options={options}
          loading={<div className="h-full w-full bg-editor-surface" aria-hidden="true" />}
        />
      </div>
    </div>
  )
}
