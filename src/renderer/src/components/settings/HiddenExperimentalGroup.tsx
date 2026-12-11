import { useState } from 'react'
import { Label } from '../ui/label'
import { Switch } from '../ui/switch'
import {
  isTerminalRenderDesyncSentinelArmed,
  setTerminalRenderDesyncSentinelArmed
} from '../terminal-pane/terminal-render-desync-trigger'
import { translate } from '@/i18n/i18n'
import { getShortcutPlatform } from '@/lib/shortcut-platform'

// Why: anything in this group is deliberately unfinished or staff-only. The
// orange treatment (header tint, label colors) is the shared visual signal
// for hidden-experimental items so future entries inherit the same
// affordance without another round of styling decisions.
export function HiddenExperimentalGroup(): React.JSX.Element {
  const isMac = getShortcutPlatform() === 'darwin'
  const [renderDiagnosticsArmed, setRenderDiagnosticsArmed] = useState(
    isTerminalRenderDesyncSentinelArmed
  )
  const onRenderDiagnosticsChange = (armed: boolean): void => {
    setTerminalRenderDesyncSentinelArmed(armed)
    setRenderDiagnosticsArmed(armed)
  }
  return (
    <section className="space-y-3 rounded-lg border border-status-warning-border bg-status-warning-background p-3">
      <h4 className="text-sm font-semibold text-status-warning-foreground">
        {translate(
          'auto.components.settings.HiddenExperimentalGroup.f2c81d904a',
          'Hidden experimental settings'
        )}
      </h4>

      <div className="flex items-start justify-between gap-4 rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2.5">
        <div className="min-w-0 shrink space-y-0.5">
          <Label className="text-status-warning-foreground">
            {translate(
              'auto.components.settings.HiddenExperimentalGroup.b09f24a51d',
              'Terminal render diagnostics'
            )}
          </Label>
          <p className="text-xs text-status-warning-foreground/80">
            {translate(
              'auto.components.settings.HiddenExperimentalGroup.7c4e18d2f6',
              'Arms the bold-glitch capture gestures on this machine: {{samplingShortcut}} starts a sampling burst; {{captureShortcut}} captures pane evidence to disk.',
              {
                samplingShortcut: isMac ? '⌘-click' : 'Ctrl+click',
                captureShortcut: isMac ? '⇧⌘-click' : 'Shift+Ctrl+click'
              }
            )}
          </p>
        </div>
        <Switch
          aria-label={translate(
            'auto.components.settings.HiddenExperimentalGroup.b09f24a51d',
            'Terminal render diagnostics'
          )}
          checked={renderDiagnosticsArmed}
          className="border-status-warning-border data-[state=unchecked]:bg-status-warning-background"
          onCheckedChange={onRenderDiagnosticsChange}
          thumbClassName="data-[state=unchecked]:bg-background"
        />
      </div>
    </section>
  )
}
