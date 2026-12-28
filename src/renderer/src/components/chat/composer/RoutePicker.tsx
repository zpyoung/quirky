import { useMemo, useState } from 'react'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { SessionOptionDescriptor } from '../../../../../shared/native-chat-session-options'
import { settingCaption } from '../../../../../shared/native-chat-picker-rules'
import type { ComposerEngineChoice, ComposerHarnessSwitch } from './composer-types'
import { EngineRail } from './EngineRail'
import { RouteColumns } from './RouteColumns'
import { RouteShortcuts } from './RouteShortcuts'
import { pluginAgentHidesModels } from './PluginAgentPickerDetails'
import { settingCaptionText } from './picker-caption-text'
import { providerLabel, type PickerRoute, type RouteModel } from './picker-route'

type Props = {
  model: SessionOptionDescriptor | undefined
  effort: SessionOptionDescriptor | undefined
  harness: ComposerHarnessSwitch | undefined
  engineChoice: ComposerEngineChoice | undefined
  onPickModel(value: string, effort?: string): void
  onPickEffort(value: string): void
  close(): void
  children: React.ReactNode
}

type Draft = { agent: string; model?: string; effort?: string }

export function RoutePicker({
  model,
  effort,
  harness,
  engineChoice,
  onPickModel,
  onPickEffort,
  close,
  children
}: Props): React.JSX.Element {
  const host = harness?.hostId ?? engineChoice?.hostId
  const current =
    harness?.harnesses.find((row) => row.isCurrent)?.agent ?? engineChoice?.current ?? ''
  const liveModels = model?.kind.type === 'select' ? model.kind : undefined
  const liveEffort = effort?.kind.type === 'select' ? effort.kind : undefined
  const [draft, setDraft] = useState<Draft | null>(null)
  const [revision, setRevision] = useState(0)
  const agent = draft?.agent ?? current
  const switching = agent !== current
  const row = harness?.harnesses.find((entry) => entry.agent === agent)
  const engine = engineChoice?.engines.find((entry) => entry.id === agent)
  const plugin = row?.plugin ?? engine?.plugin
  const unavailable =
    switching && (harness ? !row || !!row.unavailableReason : !engine || engineChoice?.locked)
  const hidden = plugin && pluginAgentHidesModels(plugin)
  const labels = useMemo(
    () =>
      new Map(
        harness?.harnesses.map((entry) => [entry.agent, entry.label] as const) ??
          engineChoice?.engines.map((entry) => [entry.id, entry.label] as const)
      ),
    [engineChoice, harness]
  )
  const choicesFor = harness?.choicesFor ?? engineChoice?.choicesFor
  const catalog = useMemo(
    () => (agent && !unavailable ? choicesFor?.(agent) : undefined),
    [agent, choicesFor, unavailable]
  )
  const choices = catalog?.state === 'ready' ? catalog.choices : undefined
  const loading =
    catalog?.state === 'loading' &&
    (switching || (draft?.model !== undefined && draft.model !== liveModels?.currentValue))
  const models = useMemo<RouteModel[]>(
    () =>
      switching
        ? (choices ?? []).map((choice) => ({
            id: choice.id,
            label: choice.catalog?.label ?? choice.label,
            ...(choice.catalog?.description ? { description: choice.catalog.description } : {})
          }))
        : (liveModels?.choices ?? []).map(({ value, label, description }) => ({
            id: value,
            label,
            ...(description ? { description } : {})
          })),
    [choices, liveModels, switching]
  )
  const modelId = switching
    ? (draft?.model ?? choices?.[0]?.id)
    : (draft?.model ?? liveModels?.currentValue)
  const selected = models.find((entry) => entry.id === modelId)
  const choice = choices?.find((entry) => entry.id === modelId)
  const changedModel = switching || modelId !== liveModels?.currentValue
  const levels = changedModel ? choice?.catalog?.efforts : liveEffort?.choices
  const defaultLevel =
    levels?.find((level) => level.value === liveEffort?.currentValue && !switching)?.value ??
    choice?.catalog?.defaultEffort
  const level = draft
    ? (draft.effort ?? (changedModel ? defaultLevel : liveEffort?.currentValue))
    : liveEffort?.currentValue
  const levelDisabled = !changedModel && effort?.settable === false
  const missingModel = modelId !== undefined && !selected
  const missingEffort =
    level !== undefined &&
    !levels?.some((entry) => entry.value === level) &&
    (changedModel || level !== liveEffort?.currentValue)
  const blocked =
    unavailable ||
    loading ||
    hidden ||
    missingModel ||
    missingEffort ||
    (switching && !!choicesFor && !selected) ||
    (!switching && changedModel && !model?.settable) ||
    (levelDisabled && level !== liveEffort?.currentValue && level !== undefined)
  const route: PickerRoute | null =
    !blocked && agent && selected && (!switching || choice?.options?.model)
      ? { agent, model: selected.id, ...(level ? { effort: level } : {}) }
      : null
  const caption = !switching && model ? settingCaption(model) : null
  const effortCaption = !changedModel && effort ? settingCaption(effort) : null

  function browse(next: Draft) {
    const target = engineChoice?.engines.find((item) => item.id === next.agent)
    if (harness?.harnesses.some((item) => item.agent === next.agent && !item.unavailableReason)) {
      harness.prepare(next.agent)
    } else if (target) {
      engineChoice?.prepare?.(target.id)
    }
    setDraft(next.agent === current && !next.model ? null : next)
    setRevision((value) => value + 1)
  }

  function apply(once: boolean) {
    if (blocked) {
      return
    }
    if (switching) {
      const options =
        choice?.options && level ? { ...choice.options, effort: level } : choice?.options
      if (harness) {
        if (once) {
          harness.pickForMessage?.(agent, options)
        } else {
          harness.switchTo(agent, options)
        }
      } else if (engine && engineChoice) {
        if (options) {
          engineChoice.onPick(engine.id, options)
        } else {
          engineChoice.onPick(engine.id)
        }
      }
    } else if (changedModel && selected) {
      if (level) {
        onPickModel(selected.id, level)
      } else {
        onPickModel(selected.id)
      }
    } else if (level && level !== liveEffort?.currentValue) {
      onPickEffort(level)
    }
    close()
  }

  return (
    <div className="flex max-h-[min(36rem,var(--radix-popover-content-available-height))] flex-col">
      <div className="scrollbar-sleek min-h-0 overflow-y-auto p-2">
        {host && <RouteShortcuts host={host} draft={route} onRecall={browse} labels={labels} />}
        <div className="flex gap-2 @max-[420px]:flex-col">
          {(harness || engineChoice) && (
            <EngineRail
              {...(harness ? { harness } : {})}
              {...(engineChoice ? { engineChoice } : {})}
              selected={agent}
              onSelect={(id) => browse({ agent: id })}
            />
          )}
          <div className="flex min-w-0 flex-1 gap-1">
            {loading && !hidden && (
              <p role="status" className="p-2 text-sm text-muted-foreground">
                {translate('components.chat.composer.harnessModelsLoading', 'Loading models…')}
              </p>
            )}
            {!unavailable && !hidden && (switching ? choices : liveModels) && (
              <RouteColumns
                key={revision}
                models={models}
                selected={modelId}
                disabled={!switching && !model?.settable}
                onSelect={(id) => {
                  if (!switching && catalog?.state === 'loading') {
                    if (harness) {
                      harness.prepare(agent)
                    } else if (engine) {
                      engineChoice?.prepare?.(engine.id)
                    }
                  }
                  setDraft({ agent, model: id })
                }}
              />
            )}
            {!hidden && !unavailable && !!levels?.length && (
              <div
                data-option="effort"
                className="scrollbar-sleek max-h-80 w-28 shrink-0 overflow-y-auto border-l border-border pl-1"
              >
                <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                  {effort?.label ?? translate('components.chat.composer.routeEffort', 'Effort')}
                </p>
                <div
                  role="radiogroup"
                  aria-label={
                    effort?.label ?? translate('components.chat.composer.routeEffort', 'Effort')
                  }
                >
                  {levels.map((entry, index) => (
                    <button
                      key={entry.value}
                      type="button"
                      role="radio"
                      aria-checked={level === entry.value}
                      title={entry.description}
                      disabled={levelDisabled}
                      tabIndex={
                        level === entry.value ||
                        (index === 0 && !levels.some((item) => item.value === level))
                          ? 0
                          : -1
                      }
                      onKeyDown={(event) => {
                        const step =
                          event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
                        if (step) {
                          event.preventDefault()
                          event.currentTarget.parentElement
                            ?.querySelectorAll('button')
                            [(index + step + levels.length) % levels.length]?.focus()
                        }
                      }}
                      onClick={() =>
                        setDraft({
                          agent,
                          ...(modelId ? { model: modelId } : {}),
                          effort: entry.value
                        })
                      }
                      className="flex w-full items-center gap-1 rounded-md px-2 py-1 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-checked:bg-accent disabled:opacity-50"
                    >
                      <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                      {level === entry.value && <Check className="size-3.5" aria-hidden />}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
        {caption && <p className="text-xs text-muted-foreground">{settingCaptionText(caption)}</p>}
        {effortCaption && (
          <p className="text-xs text-muted-foreground">{settingCaptionText(effortCaption)}</p>
        )}
        {switching && harness && !unavailable && (
          <p className="px-2 pt-2 text-xs text-muted-foreground">{harness.footerFor(agent)}</p>
        )}
        {!switching && children}
        {!loading && (unavailable || missingModel || missingEffort) && (
          <p role="alert" className="px-2 py-1 text-xs text-status-warning">
            {translate(
              'components.chat.composer.missingRoute',
              'Unavailable: {{choice}}. Choose another option.',
              { choice: unavailable ? agent : missingModel ? (modelId ?? '') : (level ?? '') }
            )}
          </p>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 border-t border-border p-2">
        <span
          className="min-w-0 flex-1 truncate px-1 text-xs text-muted-foreground"
          title={modelId}
        >
          {[
            labels.get(agent),
            selected && providerLabel(selected.id, selected.description),
            selected?.label,
            levels?.find((item) => item.value === level)?.label
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        <Button type="button" size="xs" variant="ghost" onClick={close}>
          {translate('components.chat.composer.routeCancel', 'Cancel')}
        </Button>
        {switching && harness?.pickForMessage && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={!!blocked}
            onClick={() => apply(true)}
          >
            {translate('components.chat.composer.harnessForMessage', 'For next message')}
          </Button>
        )}
        <Button type="button" size="xs" disabled={!!blocked} onClick={() => apply(false)}>
          {translate('components.chat.composer.routeApply', 'Apply')}
        </Button>
      </div>
    </div>
  )
}
