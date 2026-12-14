import React, { useEffect } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'

export type FlowInspectorTab = {
  id: string
  label: string
  hasError?: boolean
}

type FlowInspectorShellProps = {
  ariaLabel: string
  slot?: string
  /** Left side of the header, usually name fields. */
  title: React.ReactNode
  /** Header buttons shown before the close button. */
  actions?: React.ReactNode
  tabs: readonly FlowInspectorTab[]
  activeTab: string
  onTabChange: (tabId: string) => void
  tabsLabel: string
  closeLabel: string
  tabErrorLabel: string
  onClose: () => void
  children: React.ReactNode
}

/**
 * Docked inspector panel: header, tab strip and scrolling body. Escape closes it unless an
 * inner popover or select is open, so those close first.
 */
export function FlowInspectorShell({
  ariaLabel,
  slot = 'flow-inspector',
  title,
  actions,
  tabs,
  activeTab,
  onTabChange,
  tabsLabel,
  closeLabel,
  tabErrorLabel,
  onClose,
  children
}: FlowInspectorShellProps): React.JSX.Element {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) {
        return
      }
      if (
        document.querySelector(
          '[data-slot="popover-content"][data-state="open"], [data-slot="select-content"][data-state="open"]'
        )
      ) {
        return
      }
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  return (
    <div
      role="dialog"
      aria-label={ariaLabel}
      data-slot={slot}
      className="absolute top-2 right-2 bottom-2 z-20 flex w-[calc(100%-1rem)] max-w-[600px] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-floating sm:w-[52%]"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">{title}</div>
        <div className="flex items-center gap-1">
          {actions}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={closeLabel}
            onClick={onClose}
          >
            <X className="size-4" />
          </Button>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={onTabChange} className="flex min-h-0 flex-1 flex-col">
        <div className="border-b border-border px-3">
          <TabsList
            variant="line"
            aria-label={tabsLabel}
            className="w-full justify-start overflow-x-auto"
          >
            {tabs.map((tab) => (
              <TabsTrigger key={tab.id} value={tab.id} className="shrink-0">
                <span className="text-xs">{tab.label}</span>
                {tab.hasError ? (
                  <span
                    className="size-1.5 rounded-full bg-destructive"
                    aria-label={tabErrorLabel}
                  />
                ) : null}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek p-4">{children}</div>
      </Tabs>
    </div>
  )
}
