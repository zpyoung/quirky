import { Activity, Suspense, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight, EyeOff, Move, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { dockGeometry } from './dock-geometry'
import { DockResizeHandle } from './DockResizeHandle'
import {
  DOCK_SLOTS,
  type DockDimension,
  type DockLayoutAction,
  type DockLayout,
  type DockOpenTools,
  type DockSlot,
  type DockToolId
} from './dock-layout'
import { dockSlotLabel, type RailToolItem } from './rail-items'

const CARD =
  'absolute flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card text-card-foreground'

const RETAINED_DOCK_TOOLS = ['files', 'agent-sessions'] as const

function HeaderButton({
  label,
  children,
  onClick
}: {
  label: string
  children: ReactNode
  onClick: () => void
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button size="icon-xs" variant="ghost" aria-label={label} onClick={onClick}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

function DockToolHeader({
  item,
  slot,
  dispatch,
  openAsPage
}: {
  item: RailToolItem
  slot: DockSlot
  dispatch: (action: DockLayoutAction) => void
  openAsPage: (id: DockToolId) => void
}) {
  const moveLabel = translate('appRail.moveTool', 'Move tool')
  return (
    <div className="flex h-8 shrink-0 items-center justify-between gap-1 border-b border-border px-2">
      <h2 className="truncate text-xs font-semibold">{item.label}</h2>
      <div className="flex shrink-0 items-center gap-0.5 text-muted-foreground opacity-0 group-focus-within/tool:opacity-100 has-[[data-state=open]]:opacity-100">
        {item.canOpenAsPage ? (
          <HeaderButton
            label={translate('appRail.openAsPage', 'Open as page')}
            onClick={() => openAsPage(item.id)}
          >
            <ArrowUpRight />
          </HeaderButton>
        ) : null}
        <DropdownMenu modal={false}>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button size="icon-xs" variant="ghost" aria-label={moveLabel}>
                  <Move />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>{moveLabel}</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end">
            <DropdownMenuRadioGroup value={slot}>
              {DOCK_SLOTS.map((target) => (
                <DropdownMenuRadioItem
                  key={target}
                  value={target}
                  onSelect={() => dispatch({ type: 'move', id: item.id, slot: target })}
                >
                  {dockSlotLabel(target)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <HeaderButton
          label={translate('appRail.hideTool', 'Hide tool')}
          onClick={() => dispatch({ type: 'tool-visibility', id: item.id, hidden: true })}
        >
          <EyeOff />
        </HeaderButton>
        <HeaderButton
          label={translate('appRail.closeSlot', 'Close slot')}
          onClick={() => dispatch({ type: 'close', slot })}
        >
          <X />
        </HeaderButton>
      </div>
    </div>
  )
}

function DockLoading() {
  return (
    <div
      role="status"
      aria-label={translate('appRail.loadingTool', 'Loading tool')}
      className="space-y-2 p-3 motion-safe:animate-pulse"
    >
      <div className="h-3 w-3/4 rounded-sm bg-muted" />
      <div className="h-3 w-2/3 rounded-sm bg-muted" />
      <div className="h-3 w-1/2 rounded-sm bg-muted" />
    </div>
  )
}

type DockFrameProps = {
  sizes: DockLayout['sizes']
  open: DockOpenTools
  items: readonly RailToolItem[]
  dispatch: (action: DockLayoutAction) => void
  renderTool: (id: DockToolId, visible: boolean) => ReactNode
  openAsPage: (id: DockToolId) => void
  center: ReactNode
  page: ReactNode
  pageOpen: boolean
}

export function DockFrame({
  sizes,
  open,
  items,
  dispatch,
  renderTool,
  openAsPage,
  center,
  page,
  pageOpen
}: DockFrameProps) {
  const frame = useRef<HTMLDivElement>(null)
  const [bounds, setBounds] = useState({ width: 0, height: 0 })
  const [draft, setDraft] = useState<{ dimension: DockDimension; value: number } | null>(null)
  const [visited, setVisited] = useState<ReadonlySet<DockToolId>>(() => new Set())
  const newlyOpened = RETAINED_DOCK_TOOLS.filter(
    (id) => !visited.has(id) && DOCK_SLOTS.some((slot) => open[slot] === id)
  )
  if (newlyOpened.length > 0) {
    setVisited(new Set([...visited, ...newlyOpened]))
  }

  useLayoutEffect(() => {
    const node = frame.current
    if (!node) {
      return
    }
    const measure = (): void => {
      const width = node.clientWidth
      const height = node.clientHeight
      setBounds((previous) =>
        previous.width === width && previous.height === height ? previous : { width, height }
      )
    }
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    measure()
    return () => observer.disconnect()
  }, [])

  const geometry = dockGeometry(
    open,
    draft ? { ...sizes, [draft.dimension]: draft.value } : sizes,
    bounds.width,
    bounds.height
  )
  const centerLeft = geometry.center.left
  useLayoutEffect(() => {
    const frameLeft = frame.current?.getBoundingClientRect().left ?? 0
    // Why: the workspace and agent boards portal to the body, so only this frame knows where they start.
    document.documentElement.style.setProperty(
      '--workspace-sidebar-live-width',
      `${frameLeft + centerLeft}px`
    )
  }, [bounds.width, centerLeft])
  return (
    <main className="flex min-h-0 min-w-0 flex-1 pb-1" data-dock-frame="">
      <div className="relative min-h-0 min-w-0 flex-1" ref={frame}>
        <div className={cn('absolute inset-0', pageOpen && 'invisible')} inert={pageOpen}>
          <div className={CARD} style={geometry.center} data-dock-center="">
            {center}
          </div>
          {/* Keep the element order by tool id, not by slot, so moving a tool doesn't reparent its iframe. */}
          {items.map((item) => {
            const slot = DOCK_SLOTS.find((id) => open[id] === item.id)
            if (!slot && !visited.has(item.id)) {
              return null
            }
            return (
              <section
                key={item.id}
                aria-label={item.label}
                data-dock-slot={slot}
                data-dock-tool={slot ? item.id : undefined}
                tabIndex={-1}
                className={cn(CARD, 'group/tool focus-within:border-ring')}
                style={slot ? (geometry.slots[slot] ?? { display: 'none' }) : { display: 'none' }}
              >
                {slot ? (
                  <DockToolHeader
                    item={item}
                    slot={slot}
                    dispatch={dispatch}
                    openAsPage={openAsPage}
                  />
                ) : null}
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <RecoverableRenderErrorBoundary
                    boundaryId={`dock.${item.id}`}
                    surface="sidebar"
                    compact
                  >
                    <Suspense fallback={<DockLoading />}>
                      <Activity mode={slot ? 'visible' : 'hidden'}>
                        {renderTool(item.id, Boolean(slot && !pageOpen && geometry.slots[slot]))}
                      </Activity>
                    </Suspense>
                  </RecoverableRenderErrorBoundary>
                </div>
              </section>
            )
          })}
          {geometry.handles.map((handle) => (
            <DockResizeHandle
              key={handle.dimension}
              handle={handle}
              onDraft={(dimension, value) => setDraft(value === null ? null : { dimension, value })}
              onCommit={(dimension, value) => dispatch({ type: 'resize', dimension, value })}
            />
          ))}
        </div>
        {pageOpen ? (
          <section className={cn(CARD, 'inset-0')} data-dock-page="">
            {page}
          </section>
        ) : null}
      </div>
    </main>
  )
}
