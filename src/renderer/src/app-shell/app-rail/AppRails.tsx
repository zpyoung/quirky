import {
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type DragEvent,
  type ReactNode
} from 'react'
import { EyeOff, Keyboard, Move } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import {
  DOCK_SLOTS,
  type DockLayoutAction,
  type DockOpenTools,
  type DockSlot,
  type DockToolId,
  type RailPageId
} from './dock-layout'
import { railOverflow } from './rail-overflow'
import {
  dockSlotLabel,
  type RailItem,
  type RailPageItem,
  type RailToolItem,
  railItemAriaLabel
} from './rail-items'
import { RailMore } from './RailMore'

const LEFT_TOOLS = ['left-top', 'left-bottom', 'bottom-left'] as const
const RIGHT_TOOLS = ['right-top', 'right-bottom', 'bottom-right'] as const
const TOOL_DRAG_TYPE = 'application/x-quirky-dock-tool'
const STRIPE =
  'flex w-10 shrink-0 flex-col items-center gap-1 bg-sidebar py-1.5 text-sidebar-foreground'

export type RailsProps = {
  groups: Record<DockSlot, readonly RailToolItem[]>
  open: DockOpenTools
  visiblePages: readonly RailPageItem[]
  hiddenTools: readonly RailToolItem[]
  hiddenPages: readonly RailPageItem[]
  activePage: RailPageId | null
  pageOpen: boolean
  dispatch: (action: DockLayoutAction) => void
  selectTool: (id: DockToolId, slot: DockSlot) => void
  selectPage: (id: RailPageId) => void
  configureShortcut: (id: DockToolId) => void
  account: ReactNode
  children: ReactNode
}

function RailButton({
  item,
  side = 'right',
  children,
  className,
  ...props
}: ComponentProps<typeof Button> & {
  item: RailItem
  side?: 'left' | 'right'
}) {
  const Icon = item.icon
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          aria-label={railItemAriaLabel(item)}
          variant="ghost"
          size="icon-sm"
          className={cn(
            'relative text-muted-foreground aria-[current=page]:bg-accent aria-[current=page]:text-accent-foreground aria-pressed:bg-accent aria-pressed:text-accent-foreground',
            className
          )}
          {...props}
        >
          <Icon />
          {item.failed ? (
            <span
              aria-hidden
              className="pointer-events-none absolute bottom-0.5 right-0.5 size-1.5 rounded-full bg-destructive"
            />
          ) : null}
          {item.badge ? (
            <span
              aria-hidden
              className="pointer-events-none absolute right-0 top-0 rounded-full bg-primary px-0.5 text-3xs font-semibold leading-none text-primary-foreground"
            >
              {item.badge > 99 ? '99+' : item.badge}
            </span>
          ) : null}
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side={side} sideOffset={6}>
        {item.label}
        {item.badge ? ` · ${item.badge}` : null}
      </TooltipContent>
    </Tooltip>
  )
}

export function AppRails({
  groups,
  visiblePages,
  activePage,
  pageOpen,
  open,
  dispatch,
  selectTool,
  selectPage,
  configureShortcut,
  account,
  children,
  hiddenPages,
  hiddenTools
}: RailsProps) {
  const leftStripe = useRef<HTMLElement>(null)
  const [height, setHeight] = useState<number | null>(null)
  const [dragging, setDragging] = useState<DockToolId | null>(null)
  const [overSlot, setOverSlot] = useState<DockSlot | null>(null)

  useLayoutEffect(() => {
    const stripe = leftStripe.current
    if (!stripe) {
      return
    }
    const measure = (): void => setHeight(stripe.clientHeight)
    const observer = new ResizeObserver(measure)
    observer.observe(stripe)
    measure()
    return () => observer.disconnect()
  }, [])

  const left = LEFT_TOOLS.flatMap((slot) => groups[slot])
  const right = RIGHT_TOOLS.flatMap((slot) => groups[slot])
  const overflow = railOverflow(height, left.length, right.length, visiblePages.length)
  const kept = new Set([
    ...left.slice(0, overflow.leftTools),
    ...right.slice(0, overflow.rightTools)
  ])
  const foldedTools = [...left.slice(overflow.leftTools), ...right.slice(overflow.rightTools)]
  const foldedPages = visiblePages.slice(overflow.pages)

  function finishDrag(): void {
    setDragging(null)
    setOverSlot(null)
  }

  function renderToolGroup(slot: DockSlot, side: 'left' | 'right') {
    const group = groups[slot].filter((item) => kept.has(item))
    return (
      <div
        data-rail-group={slot}
        data-rail-drop-target={dragging ? slot : undefined}
        className={cn(
          'flex w-8 flex-col items-center gap-1 rounded-md',
          dragging && 'min-h-4 ring-1 ring-dashed ring-ring',
          overSlot === slot && 'bg-accent ring-2'
        )}
        aria-label={dockSlotLabel(slot)}
        role={group.length > 0 ? 'group' : undefined}
        onDragOver={(event: DragEvent) => {
          if (dragging && event.dataTransfer.types.includes(TOOL_DRAG_TYPE)) {
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
            setOverSlot(slot)
          }
        }}
        onDragLeave={(event) => {
          if (
            !(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget)
          ) {
            setOverSlot(null)
          }
        }}
        onDrop={(event) => {
          if (dragging && event.dataTransfer.getData(TOOL_DRAG_TYPE) === dragging) {
            event.preventDefault()
            dispatch({ type: 'move', id: dragging, slot })
          }
          finishDrag()
        }}
      >
        {group.map((item) => (
          <ContextMenu key={item.id}>
            <ContextMenuTrigger asChild>
              <RailButton
                item={item}
                side={side === 'left' ? 'right' : 'left'}
                data-rail-tool={item.id}
                aria-pressed={open[slot] === item.id && !pageOpen}
                draggable
                onDragStart={(event) => {
                  event.dataTransfer.setData(TOOL_DRAG_TYPE, item.id)
                  event.dataTransfer.effectAllowed = 'move'
                  setDragging(item.id)
                }}
                onDragEnd={finishDrag}
                onClick={() => selectTool(item.id, slot)}
              />
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuSub>
                <ContextMenuSubTrigger>
                  <Move className="size-3.5" />
                  {translate('appRail.moveTo', 'Move to')}
                </ContextMenuSubTrigger>
                <ContextMenuSubContent>
                  <ContextMenuRadioGroup value={slot}>
                    {DOCK_SLOTS.map((target) => (
                      <ContextMenuRadioItem
                        key={target}
                        value={target}
                        onSelect={() => dispatch({ type: 'move', id: item.id, slot: target })}
                      >
                        {dockSlotLabel(target)}
                      </ContextMenuRadioItem>
                    ))}
                  </ContextMenuRadioGroup>
                </ContextMenuSubContent>
              </ContextMenuSub>
              <ContextMenuSeparator />
              <ContextMenuItem
                onSelect={() => dispatch({ type: 'tool-visibility', id: item.id, hidden: true })}
              >
                <EyeOff className="size-3.5" />
                {translate('appRail.hideFromStripe', 'Hide from stripe')}
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => configureShortcut(item.id)}>
                <Keyboard className="size-3.5" />
                {translate('appRail.shortcut', 'Shortcut…')}
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        ))}
      </div>
    )
  }

  return (
    <div data-app-rails="" className="flex min-h-0 min-w-0 flex-1 bg-sidebar">
      <nav
        ref={leftStripe}
        aria-label={translate('appRail.leftStripe', 'Left stripe')}
        data-rail-stripe="left"
        className={STRIPE}
      >
        {renderToolGroup('left-top', 'left')}
        {renderToolGroup('left-bottom', 'left')}
        <div className="h-px w-5 shrink-0 bg-border" />
        {visiblePages.slice(0, overflow.pages).map((item) => (
          <ContextMenu key={item.id}>
            <ContextMenuTrigger asChild>
              <RailButton
                item={item}
                data-rail-page={item.id}
                aria-current={activePage === item.id ? 'page' : undefined}
                onClick={() => selectPage(item.id)}
              />
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuItem
                onSelect={() => dispatch({ type: 'page-visibility', id: item.id, hidden: true })}
              >
                <EyeOff className="size-3.5" />
                {translate('appRail.hideFromStripe', 'Hide from stripe')}
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        ))}
        <RailMore
          foldedTools={foldedTools}
          foldedPages={foldedPages}
          hiddenTools={hiddenTools}
          hiddenPages={hiddenPages}
          visiblePages={visiblePages}
          activePage={activePage}
          open={open}
          groups={groups}
          dispatch={dispatch}
          selectTool={selectTool}
          selectPage={selectPage}
        />
        <div className="min-h-0 flex-1" />
        {renderToolGroup('bottom-left', 'left')}
        {account}
      </nav>
      {children}
      <nav
        aria-label={translate('appRail.rightStripe', 'Right stripe')}
        data-rail-stripe="right"
        className={STRIPE}
      >
        {renderToolGroup('right-top', 'right')}
        {renderToolGroup('right-bottom', 'right')}
        <div className="min-h-0 flex-1" />
        {renderToolGroup('bottom-right', 'right')}
      </nav>
    </div>
  )
}
