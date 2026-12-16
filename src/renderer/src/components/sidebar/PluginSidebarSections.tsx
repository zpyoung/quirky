import { memo, useId, useState } from 'react'
import { ChevronRight, RotateCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { pluginSlotIcons } from '@/components/plugin-tab/plugin-slot-icons'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import {
  openSidebarItem,
  refreshPluginSidebar,
  usePluginSidebarSections,
  type PluginSidebarItem,
  type PluginSidebarSection
} from '@/lib/plugin-sidebar'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'

const sidebarButtonClass =
  'hover:bg-worktree-sidebar-accent hover:text-worktree-sidebar-accent-foreground dark:hover:bg-worktree-sidebar-accent focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring'

function PluginSidebarItemRow({ item }: { item: PluginSidebarItem }) {
  const id = useId()
  const descriptionId = item.description ? `${id}-description` : undefined
  const badgeId = item.badge ? `${id}-badge` : undefined
  return (
    <li>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        className={cn(
          sidebarButtonClass,
          'h-auto min-h-7 w-full gap-2 py-1 pl-6.5 pr-1.5 text-left font-normal'
        )}
        aria-labelledby={id}
        aria-describedby={
          descriptionId && badgeId ? `${descriptionId} ${badgeId}` : (descriptionId ?? badgeId)
        }
        title={item.description ? `${item.title}\n${item.description}` : item.title}
        onClick={() => openSidebarItem(item)}
      >
        <span className="min-w-0 flex-1">
          <span id={id} className="block truncate">
            {item.title}
          </span>
          {descriptionId ? (
            <span id={descriptionId} className="block truncate text-2xs text-muted-foreground">
              {item.description}
            </span>
          ) : null}
        </span>
        {badgeId ? (
          <Badge
            id={badgeId}
            variant="outline"
            className="max-w-20 border-worktree-sidebar-border px-1.5 py-0 text-3xs text-muted-foreground"
            title={item.badge}
          >
            <span className="truncate">{item.badge}</span>
          </Badge>
        ) : null}
      </Button>
    </li>
  )
}

function PluginResourceList({ items }: { items: PluginSidebarSection['items'] }) {
  return (
    <ul>
      {items.map((item) => (
        <PluginSidebarItemRow key={item.key} item={item} />
      ))}
    </ul>
  )
}

function PluginResourceSection({ section }: { section: PluginSidebarSection }) {
  const Icon = pluginSlotIcons[section.icon]
  const attributed = section.pluginName !== section.title
  return (
    <Collapsible defaultOpen>
      <CollapsibleTrigger asChild>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className={cn(
            sidebarButtonClass,
            'group/section w-full justify-start gap-1.5 text-muted-foreground'
          )}
          title={attributed ? `${section.title} · ${section.pluginName}` : section.title}
        >
          <Icon aria-hidden="true" className="size-3.5" />
          <span className="min-w-0 flex-1 truncate text-left">{section.title}</span>
          {attributed ? (
            <span className="max-w-20 truncate text-2xs font-normal">{section.pluginName}</span>
          ) : null}
          <ChevronRight
            aria-hidden="true"
            className="size-3 group-data-[state=open]/section:rotate-90"
          />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <PluginResourceList items={section.items} />
      </CollapsibleContent>
    </Collapsible>
  )
}

export const PluginSidebarSections = memo(function PluginSidebarSections() {
  useTranslation()
  const hasWorkspace = useAppStore((state) => Boolean(state.activeWorktreeId))
  const sections = usePluginSidebarSections()
  const [refreshing, setRefreshing] = useState(false)
  if (!hasWorkspace || sections.length === 0) {
    return null
  }

  const title = translate('auto.components.sidebar.PluginSidebarSections.title', 'Plugin resources')
  const refreshLabel = translate(
    'auto.components.sidebar.PluginSidebarSections.refresh',
    'Refresh plugin resources'
  )
  const refresh = async () => {
    if (refreshing) {
      return
    }
    setRefreshing(true)
    try {
      await refreshPluginSidebar()
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <section
      aria-label={title}
      className="worktree-sidebar-scrollbar max-h-[25%] shrink-0 overflow-y-auto px-2 pb-1"
    >
      <div className="flex h-6 items-center justify-between gap-1.5 pl-1">
        <span className="truncate text-xs font-medium text-muted-foreground">{title}</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              className={cn(sidebarButtonClass, 'text-muted-foreground aria-disabled:opacity-50')}
              aria-label={refreshLabel}
              aria-disabled={refreshing}
              aria-busy={refreshing}
              onClick={() => void refresh()}
            >
              <RotateCw aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {refreshLabel}
          </TooltipContent>
        </Tooltip>
      </div>
      {sections.map((section) => (
        <PluginResourceSection key={section.key} section={section} />
      ))}
    </section>
  )
})
