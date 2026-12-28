import { translate } from '@/i18n/i18n'
import { Bookmark, History, Plus, X } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type { PickerRoute } from './picker-route'
import {
  loadPickerRouteShortcuts,
  savePickerRouteShortcuts,
  type PickerPreset,
  type PickerRouteShortcuts
} from './route-shortcuts-storage'

type RouteShortcutsProps = {
  host: string
  draft: PickerRoute | null
  onRecall: (route: PickerRoute) => void
  labels: ReadonlyMap<string, string>
}

function exactRoute(labels: ReadonlyMap<string, string>, route: PickerRoute): string {
  const label = labels.get(route.agent) ?? route.agent
  return route.effort ? `${label} · ${route.model} · ${route.effort}` : `${label} · ${route.model}`
}

function sameRoute(a: PickerRoute, b: PickerRoute): boolean {
  return a.agent === b.agent && a.model === b.model && (a.effort ?? '') === (b.effort ?? '')
}

function SectionHeading({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-1.5 text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
      {icon}
      {children}
    </div>
  )
}

export function RouteShortcuts({ host, draft, onRecall, labels }: RouteShortcutsProps) {
  const [shortcuts, setShortcuts] = useState<PickerRouteShortcuts>(() =>
    loadPickerRouteShortcuts(host)
  )
  const [savingPreset, setSavingPreset] = useState(false)
  const [presetName, setPresetName] = useState('')
  const [nameError, setNameError] = useState<string | null>(null)
  const [storageFailed, setStorageFailed] = useState(false)

  const commitPresets = (presets: PickerPreset[]): void => {
    const next = { lastUsed: loadPickerRouteShortcuts(host).lastUsed, presets }
    setShortcuts(next)
    setStorageFailed(!savePickerRouteShortcuts(host, next))
  }

  const closeSaver = (): void => {
    setSavingPreset(false)
    setPresetName('')
    setNameError(null)
  }

  const submitPreset = (event: React.FormEvent): void => {
    event.preventDefault()
    if (!draft) {
      return
    }
    const name = presetName.trim()
    if (!name) {
      setNameError(translate('components.chat.composer.presetNameRequired', 'Enter a preset name.'))
      return
    }
    if (shortcuts.presets.some((preset) => preset.name.toLowerCase() === name.toLowerCase())) {
      setNameError(
        translate(
          'components.chat.composer.presetNameTaken',
          'A preset with this name already exists.'
        )
      )
      return
    }
    commitPresets([...shortcuts.presets, { name, route: draft }])
    closeSaver()
  }

  return (
    <div className="mb-2 space-y-1 border-b border-border pb-2">
      {shortcuts.lastUsed.length > 0 && (
        <section
          className="flex flex-wrap items-center gap-1.5"
          aria-label={translate('components.chat.composer.lastUsed', 'Last used')}
        >
          <SectionHeading icon={<History className="size-3.5" />}>
            {translate('components.chat.composer.lastUsed', 'Last used')}
          </SectionHeading>
          <div className="flex flex-wrap gap-1.5">
            {shortcuts.lastUsed.map((route) => {
              const tooltip = translate(
                'components.chat.composer.lastUsedRoute',
                'Last used: {{route}}',
                { route: exactRoute(labels, route) }
              )
              const isCurrent = draft !== null && sameRoute(route, draft)
              return (
                <Tooltip key={route.agent}>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      data-current={isCurrent || undefined}
                      className={cn('max-w-64 border border-border', isCurrent && 'bg-accent')}
                      aria-label={tooltip}
                      onClick={() => onRecall(route)}
                    >
                      <span className="truncate">
                        {labels.get(route.agent) ?? route.agent} · {route.model}
                        {route.effort ? ` · ${route.effort}` : ''}
                      </span>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={4}>
                    {tooltip}
                  </TooltipContent>
                </Tooltip>
              )
            })}
          </div>
        </section>
      )}

      <section
        className="flex flex-wrap items-center gap-1.5"
        aria-label={translate('components.chat.composer.presets', 'Presets')}
      >
        <SectionHeading icon={<Bookmark className="size-3.5" />}>
          {translate('components.chat.composer.presets', 'Presets')}
        </SectionHeading>
        {shortcuts.presets.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {shortcuts.presets.map((preset) => {
              const isCurrent = draft !== null && sameRoute(preset.route, draft)
              return (
                <span
                  key={preset.name}
                  className="inline-flex max-w-full items-center gap-0.5 rounded-md border border-border"
                  data-current={isCurrent || undefined}
                >
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className={cn('max-w-48', isCurrent && 'bg-accent')}
                        aria-label={translate(
                          'components.chat.composer.recallPreset',
                          'Recall preset {{name}}: {{route}}',
                          { name: preset.name, route: exactRoute(labels, preset.route) }
                        )}
                        onClick={() => onRecall(preset.route)}
                      >
                        <span className="truncate">{preset.name}</span>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top" sideOffset={4}>
                      {exactRoute(labels, preset.route)}
                    </TooltipContent>
                  </Tooltip>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="text-muted-foreground hover:text-destructive"
                    aria-label={translate(
                      'components.chat.composer.removePreset',
                      'Remove preset {{name}}',
                      { name: preset.name }
                    )}
                    onClick={() =>
                      commitPresets(shortcuts.presets.filter((entry) => entry.name !== preset.name))
                    }
                  >
                    <X />
                  </Button>
                </span>
              )
            })}
          </div>
        )}

        {savingPreset ? (
          <form onSubmit={submitPreset} className="space-y-1">
            <div className="flex items-center gap-1.5">
              <Input
                autoFocus
                value={presetName}
                maxLength={32}
                placeholder={translate('components.chat.composer.presetName', 'Preset name')}
                aria-label={translate('components.chat.composer.presetName', 'Preset name')}
                aria-invalid={nameError !== null || undefined}
                onChange={(event) => {
                  setPresetName(event.target.value)
                  setNameError(null)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.stopPropagation()
                    closeSaver()
                  }
                }}
              />
              <Button type="submit" size="sm">
                {translate('components.chat.composer.savePreset', 'Save')}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={closeSaver}>
                {translate('components.chat.composer.cancelPreset', 'Cancel')}
              </Button>
            </div>
            {nameError ? (
              <p role="alert" className="text-xs text-destructive">
                {nameError}
              </p>
            ) : null}
          </form>
        ) : draft ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="border border-dashed border-border"
            onClick={() => setSavingPreset(true)}
          >
            <Plus />
            {translate('components.chat.composer.savePresetRoute', 'Save preset')}
          </Button>
        ) : null}
      </section>

      {storageFailed ? (
        <p role="status" className="text-xs text-muted-foreground">
          {translate(
            'components.chat.composer.shortcutsNotPersisted',
            'Could not save shortcuts on this device; they last for this session only.'
          )}
        </p>
      ) : null}
    </div>
  )
}
