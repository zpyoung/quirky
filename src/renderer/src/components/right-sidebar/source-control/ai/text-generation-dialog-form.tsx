import React, { useCallback, useMemo, useState } from 'react'
import { RefreshCw, Save, Sparkles, TriangleAlert } from 'lucide-react'
import AgentLaunchPicker from '@/components/agent/AgentLaunchPicker'
import type { AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { recipeAgentFromPick } from '@/components/source-control/SourceControlRecipeAgentPicker'
import { SourceControlRecipeArguments } from '@/components/source-control/SourceControlRecipeArguments'
import { openSourceControlPickerAgentSettings } from '@/components/source-control/source-control-picker-target'
import { getAgentCatalogForAction } from '@/components/settings/source-control-action-recipe-options'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { planSourceControlTextGeneration } from '@/lib/source-control-generation-plan'
import type { AgentLaunchOverrides } from '../../../../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import { isCustomAgentId } from '../../../../../../shared/commit-message-agent-spec'
import type { ResolvedSourceControlAiGenerationParams } from '../../../../../../shared/source-control-ai'
import { formatLinkedIssueTemplateValue } from '../../../../../../shared/source-control-ai-action-variables'
import type {
  SourceControlActionRecipe,
  SourceControlTextActionId
} from '../../../../../../shared/source-control-ai-actions'
import type { SourceControlAiWriteTarget } from '../../../../../../shared/source-control-ai-recipe-save'
import type { GlobalSettings } from '../../../../../../shared/global-settings-types'
import type { Repo } from '../../../../../../shared/repo-types'
import { toast } from 'sonner'
import { SourceControlActionVariableChips } from '../../../source-control/SourceControlActionVariableChips'
import { sourceControlTextGenerationDefaultsMatchTarget } from './text-generation-defaults'
import {
  buildCommitMessageGenerationParams,
  type CommitMessageGenerationAgentChoice
} from './text-generation-params'
import { translate } from '@/i18n/i18n'

export type SourceControlTextGenerationSaveTarget = {
  target: SourceControlAiWriteTarget
  label: string
  successMessage: string
}

type SourceControlTextGenerationDialogFormProps = {
  actionId: SourceControlTextActionId
  generateLabel: string
  settings: GlobalSettings | null
  repo: Pick<Repo, 'id' | 'sourceControlAi'> | null
  target?: AgentDetectionTarget
  customAgentCommand?: string
  baseParams: ResolvedSourceControlAiGenerationParams | null
  draftRecipe?: SourceControlActionRecipe
  basePromptPreview?: string
  /** Omitted by workspace-less callers (Settings dry-run); `null` means "linked to nothing". */
  linkedIssue?: number | null
  saveTargets: SourceControlTextGenerationSaveTarget[]
  onGenerate: (params: ResolvedSourceControlAiGenerationParams) => void
  onOpenChange: (open: boolean) => void
  onSaveDefaults: (
    target: SourceControlAiWriteTarget,
    params: ResolvedSourceControlAiGenerationParams
  ) => Promise<void> | void
}

export function sourceControlTextGenerationSaveTargetKey(
  target: SourceControlAiWriteTarget
): string {
  return target.type === 'repo' ? `repo:${target.repoId}` : 'global'
}

export function getDefaultSourceControlTextGenerationSaveTargetKey(
  saveTargets: SourceControlTextGenerationSaveTarget[]
): string {
  const defaultTarget =
    saveTargets.find((saveTarget) => saveTarget.target.type === 'global') ?? saveTargets[0]
  return defaultTarget ? sourceControlTextGenerationSaveTargetKey(defaultTarget.target) : 'global'
}

export function SourceControlTextGenerationDialogForm({
  actionId,
  generateLabel,
  settings,
  repo,
  target,
  customAgentCommand,
  baseParams,
  draftRecipe,
  basePromptPreview,
  linkedIssue,
  saveTargets,
  onGenerate,
  onOpenChange,
  onSaveDefaults
}: SourceControlTextGenerationDialogFormProps): React.JSX.Element {
  const initialRecipe = baseParams ?? draftRecipe
  const [agentId, setAgentId] = useState<CommitMessageGenerationAgentChoice>(
    initialRecipe?.agentId ?? ''
  )
  const [commandTemplate, setCommandTemplate] = useState(
    initialRecipe?.commandInputTemplate ?? '{basePrompt}'
  )
  const [launchOverrides, setLaunchOverrides] = useState<AgentLaunchOverrides>({
    ...initialRecipe?.launchOptions,
    ...(initialRecipe?.agentArgs !== undefined ? { agentArgs: initialRecipe.agentArgs } : {})
  })
  const agentArgs = launchOverrides.agentArgs ?? ''
  const selectedTuiAgent = agentId && !isCustomAgentId(agentId) ? agentId : null
  const [generationError, setGenerationError] = useState<string | null>(null)
  const [savingTargetKey, setSavingTargetKey] = useState<string | null>(null)
  const defaultSaveTargetKey = getDefaultSourceControlTextGenerationSaveTargetKey(saveTargets)
  const [saveTargetKey, setSaveTargetKey] = useState(defaultSaveTargetKey)
  const commandTemplateId = `source-control-${actionId}-command-template`
  const selectedSaveTarget =
    saveTargets.find((saveTarget) => {
      return sourceControlTextGenerationSaveTargetKey(saveTarget.target) === saveTargetKey
    }) ?? saveTargets[0]

  const params = buildCommitMessageGenerationParams({
    agentId,
    commandTemplate,
    agentArgs: launchOverrides.agentArgs,
    launchOptions: {
      ...(launchOverrides.model ? { model: launchOverrides.model } : {}),
      ...(launchOverrides.optionValues ? { optionValues: launchOverrides.optionValues } : {})
    },
    baseParams,
    settings,
    customAgentCommand
  })
  // Why: chip previews only. The plan below stays synthetic so a workspace-empty
  // `{linkedIssue}` cannot disable Save/Generate for a repo- or global-scoped recipe.
  const variablePreviews = useMemo(() => {
    const previews: Record<string, string> = {}
    if (basePromptPreview) {
      previews.basePrompt = basePromptPreview
    }
    if (linkedIssue !== undefined) {
      previews.linkedIssue = formatLinkedIssueTemplateValue(linkedIssue)
    }
    return Object.keys(previews).length > 0 ? previews : undefined
  }, [basePromptPreview, linkedIssue])
  const paramsPlanResult = params ? planSourceControlTextGeneration(actionId, params) : null
  const canRunGeneration = Boolean(params && paramsPlanResult?.ok)
  const saving = savingTargetKey !== null
  const defaultsAlreadySaved = Boolean(
    params &&
    selectedSaveTarget &&
    sourceControlTextGenerationDefaultsMatchTarget({
      actionId,
      target: selectedSaveTarget.target,
      params,
      settings,
      repo
    })
  )
  const allSaveTargetsAlreadySaved = Boolean(
    params &&
    saveTargets.length > 0 &&
    saveTargets.every((saveTarget) =>
      sourceControlTextGenerationDefaultsMatchTarget({
        actionId,
        target: saveTarget.target,
        params,
        settings,
        repo
      })
    )
  )
  const showSaveRecipeControl = Boolean(selectedSaveTarget && !allSaveTargetsAlreadySaved)

  const saveCurrentDefaults = useCallback(
    async (
      saveTarget: SourceControlTextGenerationSaveTarget,
      options: { showToast: boolean; showErrors: boolean }
    ): Promise<boolean> => {
      if (!params || saving || !paramsPlanResult?.ok) {
        if (options.showErrors) {
          setGenerationError(
            paramsPlanResult && !paramsPlanResult.ok
              ? paramsPlanResult.error
              : 'Choose an agent before saving defaults.'
          )
        }
        return false
      }
      const targetKey = sourceControlTextGenerationSaveTargetKey(saveTarget.target)
      setSavingTargetKey(targetKey)
      try {
        await onSaveDefaults(saveTarget.target, params)
        if (options.showToast) {
          toast.success(saveTarget.successMessage)
        }
        return true
      } finally {
        setSavingTargetKey(null)
      }
    },
    [onSaveDefaults, params, paramsPlanResult, saving]
  )

  const handleGenerate = (): void => {
    if (!params || !paramsPlanResult?.ok) {
      setGenerationError(
        paramsPlanResult && !paramsPlanResult.ok
          ? paramsPlanResult.error
          : 'Choose an agent before generating.'
      )
      return
    }
    onGenerate(params)
    onOpenChange(false)
  }

  const handleSaveDefaults = async (
    saveTarget: SourceControlTextGenerationSaveTarget
  ): Promise<void> => {
    await saveCurrentDefaults(saveTarget, { showToast: true, showErrors: true })
  }

  return (
    <>
      <div className="min-w-0 space-y-4">
        <div className="space-y-2">
          <Label className="text-xs">
            {translate(
              'auto.components.right.sidebar.SourceControlTextGenerationDialogForm.9c14186dd2',
              'Agent'
            )}
          </Label>
          <AgentLaunchPicker
            value={{ agent: agentId || null, overrides: launchOverrides }}
            agents={getAgentCatalogForAction(actionId, agentId || null)}
            target={target}
            defaultAgent={settings?.defaultTuiAgent}
            textTask
            allowChat={false}
            allowBlankTerminal={false}
            onOpenManageAgents={openSourceControlPickerAgentSettings}
            triggerClassName="w-full"
            ariaLabel={translate(
              'auto.components.right.sidebar.SourceControlTextGenerationDialogForm.9c14186dd2',
              'Agent'
            )}
            onValueChange={(pick) => {
              const agent = recipeAgentFromPick(pick)
              if (!agent) {
                return
              }
              setAgentId(agent)
              setLaunchOverrides((current) => ({
                ...(pick.overrides?.model ? { model: pick.overrides.model } : {}),
                ...(pick.overrides?.optionValues
                  ? { optionValues: pick.overrides.optionValues }
                  : {}),
                ...(current.agentArgs !== undefined ? { agentArgs: current.agentArgs } : {})
              }))
              setGenerationError(null)
            }}
          />
        </div>

        <SourceControlRecipeArguments
          id={`source-control-${actionId}-agent-args`}
          agent={selectedTuiAgent}
          value={agentArgs}
          launchOptions={launchOverrides}
          onChange={(value) => {
            setLaunchOverrides((current) => ({ ...current, agentArgs: value }))
            setGenerationError(null)
          }}
        />

        <div className="space-y-2">
          <Label htmlFor={commandTemplateId} className="text-xs">
            {translate(
              'auto.components.right.sidebar.SourceControlTextGenerationDialogForm.1f6fcfb6cf',
              'Command template'
            )}
          </Label>
          <textarea
            id={commandTemplateId}
            rows={8}
            value={commandTemplate}
            spellCheck={false}
            onChange={(event) => {
              setCommandTemplate(event.target.value)
              setGenerationError(null)
            }}
            className="box-border min-w-0 w-full max-w-full resize-y rounded-md border border-border bg-background px-2.5 py-2 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/70 focus-visible:ring-1 focus-visible:ring-ring"
          />
          <SourceControlActionVariableChips
            actionId={actionId}
            variablePreviews={variablePreviews}
            onInsert={(variable) => {
              const separator =
                commandTemplate.endsWith('\n') || commandTemplate.length === 0 ? '' : ' '
              setCommandTemplate(`${commandTemplate}${separator}{${variable}}`)
              setGenerationError(null)
            }}
          />
        </div>

        {showSaveRecipeControl ? (
          <div className="space-y-2">
            <Label className="text-xs">
              {translate(
                'auto.components.right.sidebar.SourceControlTextGenerationDialogForm.d91b0a189d',
                'Save recipe'
              )}
            </Label>
            <Select value={saveTargetKey} onValueChange={setSaveTargetKey}>
              <SelectTrigger size="sm" className="h-8 w-full text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {saveTargets.map((saveTarget) => {
                  const targetKey = sourceControlTextGenerationSaveTargetKey(saveTarget.target)
                  return (
                    <SelectItem key={targetKey} value={targetKey}>
                      {saveTarget.label}
                    </SelectItem>
                  )
                })}
              </SelectContent>
            </Select>
          </div>
        ) : null}

        {generationError ? (
          <p className="flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            <TriangleAlert className="mt-px size-3.5 shrink-0" />
            {generationError}
          </p>
        ) : null}
      </div>

      <DialogFooter className="flex-wrap gap-2 sm:justify-end">
        {selectedSaveTarget && !defaultsAlreadySaved ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!canRunGeneration || saving}
            onClick={() => void handleSaveDefaults(selectedSaveTarget)}
          >
            {savingTargetKey === saveTargetKey ? (
              <RefreshCw className="size-4 animate-spin" />
            ) : (
              <Save className="size-4" />
            )}
            {translate(
              'auto.components.right.sidebar.SourceControlTextGenerationDialogForm.25fcd8e49a',
              'Save defaults'
            )}
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          disabled={!canRunGeneration || saving}
          onClick={handleGenerate}
        >
          <Sparkles className="size-4" />
          {generateLabel}
        </Button>
      </DialogFooter>
    </>
  )
}
