import { RefreshCw } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'

export const RAIL_PAGE_GUTTER_X = 'px-6 @max-[40rem]/rail-page:px-4'
export const RAIL_PAGE_HIDE_NARROW = '@max-[40rem]/rail-page:sr-only'

export function RailPage({ className, ...props }: ComponentProps<'div'>): React.JSX.Element {
  return (
    <Card
      data-rail-page=""
      className={cn(
        '@container/rail-page relative min-h-0 min-w-0 flex-1 gap-0 overflow-hidden border-border py-0 shadow-none',
        className
      )}
      {...props}
    />
  )
}

export function RailPageBand({ className, ...props }: ComponentProps<'header'>): React.JSX.Element {
  return (
    <header
      data-rail-page-header=""
      className={cn(
        'flex min-h-13 shrink-0 items-center gap-3 border-b border-border py-2',
        RAIL_PAGE_GUTTER_X,
        className
      )}
      {...props}
    />
  )
}

export function RailPageHeader({
  title,
  count,
  meta,
  actions,
  children,
  className
}: {
  title: string
  count?: number | null
  meta?: ReactNode
  actions?: ReactNode
  children?: ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <RailPageBand className={className}>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
        <h1 className="min-w-0 truncate text-base font-semibold">{title}</h1>
        {count != null ? (
          <Badge variant="secondary" className="shrink-0 tabular-nums" data-rail-page-count="">
            {count}
          </Badge>
        ) : null}
        {meta ? (
          <span className="min-w-0 truncate text-xs text-muted-foreground">{meta}</span>
        ) : null}
        {children}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
    </RailPageBand>
  )
}

export function RailPageToolbar({ className, ...props }: ComponentProps<'div'>): React.JSX.Element {
  return (
    <div
      data-rail-page-toolbar=""
      className={cn(
        'flex min-h-10.5 min-w-0 shrink-0 flex-wrap items-center gap-2 border-b border-border py-1',
        RAIL_PAGE_GUTTER_X,
        className
      )}
      {...props}
    />
  )
}

export function RailPageBody({ className, ...props }: ComponentProps<'div'>): React.JSX.Element {
  return <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col', className)} {...props} />
}

export function RailPageScroll({ className, ...props }: ComponentProps<'div'>): React.JSX.Element {
  return (
    <div
      className={cn('scrollbar-sleek min-h-0 min-w-0 flex-1 overflow-auto', className)}
      {...props}
    />
  )
}

export function RailPageNotice({ className, ...props }: ComponentProps<'div'>): React.JSX.Element {
  return <div className={cn('shrink-0 py-2', RAIL_PAGE_GUTTER_X, className)} {...props} />
}

export function RailPageLoading({ label }: { label: string }): React.JSX.Element {
  return (
    <RailPageNotice role="status">
      <span className="sr-only">{label}</span>
      <div aria-hidden className="space-y-4 py-3">
        <div className="h-3 w-2/3 rounded-sm bg-muted motion-safe:animate-pulse" />
        <div className="h-3 w-1/2 rounded-sm bg-muted motion-safe:animate-pulse" />
        <div className="h-3 w-3/5 rounded-sm bg-muted motion-safe:animate-pulse" />
      </div>
    </RailPageNotice>
  )
}

export function RailPageError({
  message,
  onRetry,
  busy
}: {
  message: string
  onRetry: () => void
  busy?: boolean
}): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm">
      <p
        role="alert"
        className="min-w-0 flex-1 wrap-break-word whitespace-pre-line text-destructive"
      >
        {message}
      </p>
      <Button type="button" variant="outline" size="sm" onClick={onRetry} disabled={busy}>
        {translate('common.retry', 'Retry')}
      </Button>
    </div>
  )
}

export function RailPageRefreshButton({
  label,
  busy,
  onRefresh
}: {
  label: string
  busy: boolean
  onRefresh: () => void
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onRefresh}
          disabled={busy}
          aria-label={label}
          aria-busy={busy || undefined}
        >
          <RefreshCw className={busy ? 'motion-safe:animate-spin' : undefined} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
