import { Check, ChevronLeft, ChevronRight, Circle } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { BrowserExtensionGuestMenuRow } from '../../../../../shared/browser-guest-events'

export function BrowserPageExtensionMenuRows({
  rows,
  itemClass,
  back,
  select,
  open
}: {
  rows: BrowserExtensionGuestMenuRow[]
  itemClass: string
  back?: () => void
  select: (command: number) => void
  open: (children: BrowserExtensionGuestMenuRow[]) => void
}): React.JSX.Element {
  return (
    <>
      {back ? (
        <button className={itemClass} role="menuitem" onClick={back}>
          <ChevronLeft aria-hidden className="size-4 shrink-0" />
          {translate('auto.components.browser.pane.BrowserPane.40edfa75cb', 'Back')}
        </button>
      ) : null}
      <hr role="separator" className="my-1 h-px border-0 bg-border/70" />
      {rows.map(({ title, type, checked, enabled, children, command }, index) => {
        if (type === 'separator') {
          return <hr key={index} role="separator" className="my-1 h-px border-0 bg-border/70" />
        }
        const role =
          type === 'checkbox' ? 'menuitemcheckbox' : type === 'radio' ? 'menuitemradio' : 'menuitem'
        const selected = role !== 'menuitem' ? checked : undefined
        return (
          <button
            key={index}
            className={itemClass}
            role={role}
            aria-checked={selected}
            aria-haspopup={children.length ? 'menu' : undefined}
            disabled={!enabled}
            title={title}
            onClick={() => {
              if (children.length) {
                open(children)
              } else if (command !== undefined) {
                select(command)
              }
            }}
          >
            {type === 'checkbox' ? (
              <span aria-hidden className="size-4 shrink-0">
                {checked ? <Check className="size-4" /> : null}
              </span>
            ) : null}
            {type === 'radio' ? (
              <span aria-hidden className="size-4 shrink-0">
                {checked ? <Circle className="size-3 fill-current" /> : null}
              </span>
            ) : null}
            <span className="max-w-64 truncate">{title}</span>
            {children.length ? (
              <ChevronRight aria-hidden className="ml-auto size-4 shrink-0" />
            ) : null}
          </button>
        )
      })}
    </>
  )
}
