import { translate } from '@/i18n/i18n'
import { createElement, useCallback, useRef, useSyncExternalStore } from 'react'
import {
  ChevronDown,
  ClipboardList,
  FilePenLine,
  Hand,
  ShieldAlert,
  ShieldCheck,
  type LucideIcon
} from 'lucide-react'
import { buttonVariants } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../shared/agent-chat-permission-mode'
import {
  modeChipLabel,
  pickerModeRows,
  type PickerModeRow
} from '../../../../../shared/native-chat-picker-rules'
import type { ComposerSettings } from './composer-types'
import {
  focusPickerControl,
  isTabStop,
  moveRadioFocus,
  PickerCaption,
  PickerOptionRow
} from './ModelChip'
import { useChatAppearanceScopeProps } from '../chat-appearance-style'

const MODE_ICONS = new Map<string, LucideIcon>([
  ['Hand', Hand],
  ['FilePenLine', FilePenLine],
  ['ShieldCheck', ShieldCheck],
  ['ShieldAlert', ShieldAlert],
  ['ClipboardList', ClipboardList]
])

export function ModeIcon({ name }: { name: string }): React.JSX.Element {
  return createElement(MODE_ICONS.get(name) ?? Hand, {
    className: 'size-3.5 shrink-0',
    'aria-hidden': true
  })
}

export function PermissionModeRows({
  rows,
  label,
  settable,
  onPick
}: {
  rows: readonly PickerModeRow[]
  label?: string
  settable: boolean
  onPick: (value: string) => void
}) {
  const checked = rows.find((row) => row.checked)?.value
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={moveRadioFocus}>
      {rows.map((row, index) => (
        <PickerOptionRow
          key={row.value}
          label={row.label}
          description={row.description}
          checked={row.checked}
          tabbable={isTabStop(rows, checked, index)}
          disabled={!settable}
          warning={row.warning}
          icon={<ModeIcon name={row.iconName} />}
          onSelect={() => onPick(row.value)}
        />
      ))}
    </div>
  )
}

/**
 * The permission-mode chip: the mode in force as icon and name, tinted only for Full access. It
 * drops to the icon alone when the composer toolbar is narrow. Plan is one of the rows when
 * `planModeAvailable`.
 */
export function ModeChip({
  settings,
  planModeAvailable,
  open,
  onOpenChange,
  focusMode,
  notice,
  onPickMode
}: {
  settings: ComposerSettings
  planModeAvailable: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  /** A `/mode` command wants the current mode focused on open. */
  focusMode: boolean
  notice: string | null
  onPickMode: (value: string) => void
}): React.JSX.Element | null {
  const { surface } = settings
  const subscribe = useCallback(
    (onChange: () => void) => surface.subscribe(() => onChange()),
    [surface]
  )
  const snapshot = useSyncExternalStore(subscribe, () => surface.getSnapshot())
  const content = useRef<HTMLDivElement>(null)
  const scope = useChatAppearanceScopeProps('w-52')

  const chip = modeChipLabel(snapshot)
  const rows = pickerModeRows(snapshot, planModeAvailable)
  if (!chip || rows.length === 0) {
    return null
  }
  const descriptor = snapshot.find((entry) => entry.id === AGENT_CHAT_PERMISSION_MODE_OPTION_ID)
  const checked = rows.find((row) => row.checked)
  const settable = descriptor?.settable === true
  const name = translate('components.chat.composer.modeChip', 'Permission mode: {{mode}}', {
    mode: chip.label
  })

  return (
    <TooltipProvider delayDuration={400}>
      <Popover open={open} onOpenChange={onOpenChange}>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label={name}
                className={cn(
                  buttonVariants({ variant: 'ghost', size: 'xs' }),
                  'shrink-0',
                  chip.warning &&
                    'bg-status-warning-background text-status-warning hover:bg-status-warning-background hover:text-status-warning'
                )}
              >
                <ModeIcon name={chip.iconName} />
                <span className="hidden @md/toolbar:inline">{chip.label}</span>
                <ChevronDown />
              </button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="top">
            {checked?.description ? `${chip.label}: ${checked.description}` : chip.label}
          </TooltipContent>
        </Tooltip>
        <PopoverContent
          ref={content}
          align="start"
          side="top"
          collisionPadding={8}
          wheelScroll
          onOpenAutoFocus={(event) => {
            if (focusPickerControl(content.current, focusMode ? 'mode' : null)) {
              event.preventDefault()
            }
          }}
          {...scope}
          aria-label={translate('components.chat.composer.modePopover', 'Permission mode')}
        >
          <div data-option="mode" className="p-1.5">
            <p className="px-2 pt-1.5 pb-0.5 text-xs font-medium text-muted-foreground">
              {descriptor?.label}
            </p>
            <PermissionModeRows
              rows={rows}
              label={descriptor?.label}
              settable={settable}
              onPick={(value) => {
                onPickMode(value)
                onOpenChange(false)
              }}
            />
            {descriptor ? <PickerCaption descriptor={descriptor} /> : null}
            {notice ? (
              <p
                role="status"
                className="mx-2 mt-1.5 rounded-md bg-accent px-2 py-1 text-xs text-accent-foreground"
              >
                {notice}
              </p>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>
    </TooltipProvider>
  )
}
