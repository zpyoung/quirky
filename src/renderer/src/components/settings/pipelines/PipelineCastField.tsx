import React, { useMemo } from 'react'
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import { getAgentSessionOptionCatalog } from '../../../../../shared/agent-session-option-catalog'
import { CAST_RULE_VALUES } from '../../../../../shared/fork-workstreams/workstream-pipeline-schema'
import type {
  CastRule,
  CastSelector,
  StageCast
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import type { TuiAgent } from '../../../../../shared/tui-agent'
import {
  ALL_TUI_AGENTS,
  TUI_AGENT_DISPLAY_NAMES
} from '../../../../../shared/tui-agent-display-names'
import { DEFAULT_DISABLED_TUI_AGENTS } from '../../../../../shared/tui-agent-selection'

const DEFAULT_EFFORT_CHOICES = ['low', 'medium', 'high', 'xhigh'] as const
const DEFAULT_SENTINEL = '__default__'

const RULE_LABELS: Record<CastRule, string> = {
  'different-family': 'Different model family from every author',
  'cheap-tier': 'Cheap tier',
  'strong-tier': 'Strong tier',
  any: 'Any enabled agent'
}

type PipelineCastFieldProps = {
  label?: string
  description?: string
  cast: StageCast | null
  onChange: (next: StageCast | null) => void
  compact?: boolean
  className?: string
}

function effortChoicesFor(agent: TuiAgent, modelId: string | undefined): string[] {
  const catalog = getAgentSessionOptionCatalog(agent)
  if (!catalog) {
    return [...DEFAULT_EFFORT_CHOICES]
  }
  const model =
    (modelId ? catalog.models.find((entry) => entry.id === modelId) : undefined) ??
    catalog.models.find((entry) => entry.isDefault) ??
    catalog.models[0]
  const options = model?.options ?? catalog.unknownModelOptions ?? []
  const effortOption = options.find(
    (option) =>
      (option.id === 'effort' || option.id === 'reasoning_effort') && option.kind.type === 'select'
  )
  if (effortOption && effortOption.kind.type === 'select') {
    return effortOption.kind.choices.map((choice) => choice.value)
  }
  return [...DEFAULT_EFFORT_CHOICES]
}

function castSelectorBaseKey(selector: CastSelector): string {
  return selector.kind === 'agent'
    ? `agent:${selector.agent}:${selector.model ?? ''}:${selector.effort ?? ''}`
    : `rule:${selector.rule}`
}

function CastSelectorRow({
  index,
  total,
  selector,
  availableAgents,
  canMoveUp,
  canMoveDown,
  compact,
  onChange,
  onMove,
  onRemove
}: {
  index: number
  total: number
  selector: CastSelector
  availableAgents: readonly TuiAgent[]
  canMoveUp: boolean
  canMoveDown: boolean
  compact: boolean
  onChange: (next: CastSelector) => void
  onMove: (direction: -1 | 1) => void
  onRemove: () => void
}): React.JSX.Element {
  const defaultAgent = availableAgents[0] ?? 'claude'

  const agentOptions = useMemo(() => {
    if (selector.kind !== 'agent' || availableAgents.includes(selector.agent)) {
      return availableAgents
    }
    return [selector.agent, ...availableAgents]
  }, [availableAgents, selector])

  const modelChoices = useMemo(() => {
    if (selector.kind !== 'agent') {
      return []
    }
    const catalog = getAgentSessionOptionCatalog(selector.agent)
    const models = catalog?.models.map((model) => ({ id: model.id, label: model.label })) ?? []
    if (selector.model && !models.some((model) => model.id === selector.model)) {
      return [{ id: selector.model, label: selector.model }, ...models]
    }
    return models
  }, [selector])

  const effortChoices = useMemo(() => {
    if (selector.kind !== 'agent') {
      return []
    }
    const base = effortChoicesFor(selector.agent, selector.model)
    if (selector.effort && !base.includes(selector.effort)) {
      return [selector.effort, ...base]
    }
    return base
  }, [selector])

  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-1.5 rounded-md border border-border/70 bg-background/60 p-1.5',
        compact ? 'text-xs' : 'text-sm'
      )}
      data-cast-row={index}
    >
      <span className="w-5 shrink-0 text-center font-mono text-2xs text-muted-foreground tabular-nums">
        {index + 1}
      </span>

      <Select
        value={selector.kind}
        onValueChange={(value) => {
          if (value === 'agent') {
            onChange({ kind: 'agent', agent: defaultAgent })
          } else if (value === 'rule') {
            onChange({ kind: 'rule', rule: 'different-family' })
          }
        }}
      >
        <SelectTrigger
          size="sm"
          className="h-7 w-[88px]"
          aria-label={translate('settings.pipelines.cast.kind', 'Cast {{index}} kind', {
            index: index + 1
          })}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="agent">
            {translate('settings.pipelines.cast.kindAgent', 'Agent')}
          </SelectItem>
          <SelectItem value="rule">
            {translate('settings.pipelines.cast.kindRule', 'Rule')}
          </SelectItem>
        </SelectContent>
      </Select>

      {selector.kind === 'agent' ? (
        <>
          <Select
            value={selector.agent}
            onValueChange={(value) => {
              const matched = ALL_TUI_AGENTS.find((candidate) => candidate === value)
              if (matched) {
                onChange({ kind: 'agent', agent: matched })
              }
            }}
          >
            <SelectTrigger
              size="sm"
              className="h-7 min-w-[112px] flex-1"
              aria-label={translate('settings.pipelines.cast.agent', 'Cast {{index}} agent', {
                index: index + 1
              })}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {agentOptions.map((agent) => (
                <SelectItem key={agent} value={agent}>
                  {TUI_AGENT_DISPLAY_NAMES[agent] ?? agent}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select
            value={selector.model ?? DEFAULT_SENTINEL}
            onValueChange={(value) =>
              onChange({
                kind: 'agent',
                agent: selector.agent,
                ...(value === DEFAULT_SENTINEL ? {} : { model: value }),
                ...(selector.effort ? { effort: selector.effort } : {})
              })
            }
          >
            <SelectTrigger
              size="sm"
              className="h-7 min-w-[112px] flex-1"
              aria-label={translate('settings.pipelines.cast.model', 'Cast {{index}} model', {
                index: index + 1
              })}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={DEFAULT_SENTINEL}>
                {translate('settings.pipelines.cast.agentDefault', 'Agent default')}
              </SelectItem>
              {modelChoices.map((model) => (
                <SelectItem key={model.id} value={model.id}>
                  {model.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select
            value={selector.effort ?? DEFAULT_SENTINEL}
            onValueChange={(value) =>
              onChange({
                kind: 'agent',
                agent: selector.agent,
                ...(selector.model ? { model: selector.model } : {}),
                ...(value === DEFAULT_SENTINEL ? {} : { effort: value })
              })
            }
          >
            <SelectTrigger
              size="sm"
              className="h-7 w-[92px]"
              aria-label={translate('settings.pipelines.cast.effort', 'Cast {{index}} effort', {
                index: index + 1
              })}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={DEFAULT_SENTINEL}>
                {translate('settings.pipelines.cast.effortDefault', 'Default')}
              </SelectItem>
              {effortChoices.map((effort) => (
                <SelectItem key={effort} value={effort}>
                  {effort}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </>
      ) : (
        <Select
          value={selector.rule}
          onValueChange={(value) => {
            const matched = CAST_RULE_VALUES.find((rule) => rule === value)
            if (matched) {
              onChange({ kind: 'rule', rule: matched })
            }
          }}
        >
          <SelectTrigger
            size="sm"
            className="h-7 min-w-[160px] flex-1"
            aria-label={translate('settings.pipelines.cast.rule', 'Cast {{index}} rule', {
              index: index + 1
            })}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CAST_RULE_VALUES.map((rule) => (
              <SelectItem key={rule} value={rule}>
                {translate(`settings.pipelines.cast.ruleOption.${rule}`, RULE_LABELS[rule])}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}

      <div className="ml-auto flex items-center gap-0.5">
        {total > 1 ? (
          <>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={!canMoveUp}
              aria-label={translate('settings.pipelines.cast.moveUp', 'Move cast {{index}} up', {
                index: index + 1
              })}
              onClick={() => onMove(-1)}
            >
              <ArrowUp className="size-3" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={!canMoveDown}
              aria-label={translate(
                'settings.pipelines.cast.moveDown',
                'Move cast {{index}} down',
                {
                  index: index + 1
                }
              )}
              onClick={() => onMove(1)}
            >
              <ArrowDown className="size-3" />
            </Button>
          </>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={translate('settings.pipelines.cast.remove', 'Remove cast {{index}}', {
            index: index + 1
          })}
          onClick={onRemove}
        >
          <X className="size-3" />
        </Button>
      </div>
    </div>
  )
}

export function PipelineCastField({
  label,
  description,
  cast,
  onChange,
  compact = false,
  className
}: PipelineCastFieldProps): React.JSX.Element {
  const disabledTuiAgents = useAppStore(
    (state) => state.settings?.disabledTuiAgents ?? DEFAULT_DISABLED_TUI_AGENTS
  )

  const enabledAgents = useMemo(() => {
    const disabled = new Set(disabledTuiAgents)
    const filtered = ALL_TUI_AGENTS.filter((agent) => !disabled.has(agent))
    return filtered.length > 0 ? filtered : ALL_TUI_AGENTS
  }, [disabledTuiAgents])

  const defaultAgent = enabledAgents[0] ?? 'claude'

  const selectors: CastSelector[] = cast ? [cast.primary, ...cast.fallbacks] : []
  const seenSelectorCounts = new Map<string, number>()
  const keyedSelectors = selectors.map((selector) => {
    const base = castSelectorBaseKey(selector)
    const occurrence = seenSelectorCounts.get(base) ?? 0
    seenSelectorCounts.set(base, occurrence + 1)
    return {
      selector,
      key: occurrence === 0 ? base : `${base}#${occurrence}`
    }
  })

  const updateSelectors = (next: CastSelector[]): void => {
    if (next.length === 0) {
      onChange(null)
      return
    }
    const [primary, ...fallbacks] = next
    onChange({ primary, fallbacks })
  }

  return (
    <div className={cn('space-y-2', className)}>
      {label || cast !== null ? (
        <div className="flex items-center justify-between gap-2">
          <div className="space-y-0.5">
            {label ? (
              <Label>{compact ? <span className="text-xs">{label}</span> : label}</Label>
            ) : null}
            {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
          </div>
          {cast !== null ? (
            <Button type="button" variant="ghost" size="xs" onClick={() => onChange(null)}>
              <span className="text-muted-foreground">
                {translate('settings.pipelines.cast.useDefault', 'Use default')}
              </span>
            </Button>
          ) : null}
        </div>
      ) : null}

      {cast === null ? (
        <div className="flex items-center justify-between gap-2 rounded-md border border-dashed border-border bg-muted/20 px-3 py-2">
          <span className="text-xs text-muted-foreground">
            {translate(
              'settings.pipelines.cast.workstreamDefault',
              'Workstream default worker agent'
            )}
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() =>
              onChange({
                primary: { kind: 'agent', agent: defaultAgent },
                fallbacks: []
              })
            }
          >
            {translate('settings.pipelines.cast.customize', 'Customize cast')}
          </Button>
        </div>
      ) : (
        <div className="space-y-1.5">
          {keyedSelectors.map(({ selector, key }, rowIndex) => (
            <CastSelectorRow
              key={key}
              index={rowIndex}
              total={selectors.length}
              selector={selector}
              availableAgents={enabledAgents}
              canMoveUp={rowIndex > 0}
              canMoveDown={rowIndex < selectors.length - 1}
              compact={compact}
              onChange={(nextSelector) => {
                const updated = [...selectors]
                updated[rowIndex] = nextSelector
                updateSelectors(updated)
              }}
              onMove={(direction) => {
                const targetIndex = rowIndex + direction
                if (targetIndex < 0 || targetIndex >= selectors.length) {
                  return
                }
                const updated = [...selectors]
                const current = updated[rowIndex]
                updated[rowIndex] = updated[targetIndex]
                updated[targetIndex] = current
                updateSelectors(updated)
              }}
              onRemove={() => {
                const updated = selectors.filter((_, idx) => idx !== rowIndex)
                updateSelectors(updated)
              }}
            />
          ))}
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() =>
                updateSelectors([...selectors, { kind: 'agent', agent: defaultAgent }])
              }
            >
              <Plus className="size-3" />
              {translate('settings.pipelines.cast.addFallback', 'Add fallback')}
            </Button>
            <span className="text-2xs text-muted-foreground">
              {translate(
                'settings.pipelines.cast.fallbackHint',
                'Tried in order; if none fits, Quirky asks you.'
              )}
            </span>
          </div>
        </div>
      )}
    </div>
  )
}
