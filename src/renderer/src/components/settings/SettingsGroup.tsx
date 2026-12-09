import type React from 'react'
import { useLayoutEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { SettingsSubsectionHeader } from './SettingsFormControls'

const SETTINGS_GROUP_INSET_CLASS = 'px-5'
export const SETTINGS_GROUP_BLEED_CLASS = '-mx-5'
export const SETTINGS_GROUP_ROW_BLEED_CLASS = '-mx-5 px-5'
export const SETTINGS_GROUP_NESTED_INSET_CLASS = 'pl-5'

type SettingsGroupProps = {
  title?: React.ReactNode
  description?: React.ReactNode
  action?: React.ReactNode
  /** Lets a narrow header put the action under the title and description instead of beside them. */
  wrapAction?: boolean
  children?: React.ReactNode
  className?: string
  bodyClassName?: string
  bodyRef?: React.Ref<HTMLDivElement>
  /** Anchors the card, the same element a search for the group title lands on. */
  id?: string
  onHeaderClick?: (event: React.MouseEvent<HTMLDivElement>) => void
}

// Title sits outside the card so each group's start and end read at a glance.
export function SettingsGroup({
  id,
  title,
  description,
  action,
  wrapAction,
  children,
  className,
  bodyClassName,
  bodyRef,
  onHeaderClick
}: SettingsGroupProps): React.JSX.Element {
  const body = (
    <div
      ref={bodyRef}
      data-settings-group-body=""
      className="-mt-px [&_[data-settings-row]:not([data-settings-group-body]_[data-settings-row]_*)]:border-t [&_[data-settings-row]:not([data-settings-group-body]_[data-settings-row]_*)]:border-t-border [&_[data-settings-row-hover]:hover]:border-t-transparent! [&_[data-settings-row-hover]:hover+[data-settings-row]]:border-t-transparent!"
    >
      {children}
    </div>
  )
  const card = (
    <div
      id={id}
      data-settings-group-card=""
      className={cn(
        'overflow-hidden rounded-xl border border-border bg-card/50 shadow-xs has-[>[data-settings-group-body]:empty]:hidden',
        SETTINGS_GROUP_INSET_CLASS,
        bodyClassName
      )}
    >
      {body}
    </div>
  )
  return (
    <section data-settings-group="" className={cn('space-y-3', className)}>
      {title ? (
        <SettingsGroupHeader
          title={title}
          description={description}
          action={action}
          wrapAction={wrapAction}
          onClick={onHeaderClick}
        />
      ) : null}
      {card}
    </section>
  )
}

export function SettingsGroupHeader({
  title,
  description,
  action,
  wrapAction = false,
  className,
  onClick
}: Pick<SettingsGroupProps, 'title' | 'description' | 'action' | 'wrapAction' | 'className'> & {
  onClick?: (event: React.MouseEvent<HTMLDivElement>) => void
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex items-end justify-between gap-3 px-1',
        wrapAction && 'flex-wrap gap-y-2',
        className
      )}
      onClick={onClick}
    >
      <div className={cn('min-w-0 space-y-1', wrapAction && 'min-w-[min(15rem,100%)] flex-1')}>
        <h3 data-settings-group-heading="" className="text-base font-semibold leading-tight">
          {title}
        </h3>
        {description ? (
          <p data-settings-group-description="" className="text-xs text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {action ? <div className={cn('shrink-0', wrapAction && 'max-w-full')}>{action}</div> : null}
    </div>
  )
}

export function SettingsGroupNestedRows({
  children,
  className
}: {
  children?: React.ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <div
      className={cn(
        SETTINGS_GROUP_NESTED_INSET_CLASS,
        'divide-y divide-border border-t border-border',
        className
      )}
    >
      {children}
    </div>
  )
}

export const SETTINGS_GROUP_SCROLL_ROW_LIMIT = 5

export function SettingsGroupScrollRows({
  rowCount,
  label,
  children
}: {
  rowCount: number
  label: string
  children?: React.ReactNode
}): React.JSX.Element {
  if (rowCount <= SETTINGS_GROUP_SCROLL_ROW_LIMIT) {
    return <>{children}</>
  }
  return <CappedSettingsRows label={label}>{children}</CappedSettingsRows>
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]'

function CappedSettingsRows({
  label,
  children
}: {
  label: string
  children?: React.ReactNode
}): React.JSX.Element {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const rowsRef = useRef<HTMLDivElement>(null)
  const [scrollerFocusable, setScrollerFocusable] = useState(false)

  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    const rows = rowsRef.current
    if (!scroller || !rows) {
      return
    }
    const listRows = (): HTMLElement[] => [
      ...rows.querySelectorAll<HTMLElement>(':scope > [data-settings-row]')
    ]
    const fit = (): void => {
      const next = listRows()[SETTINGS_GROUP_SCROLL_ROW_LIMIT]
      const box = next?.getBoundingClientRect()
      const height = box ? box.top + box.height / 2 - rows.getBoundingClientRect().top : 0
      scroller.style.maxHeight = height > 0 ? `${height}px` : ''
    }
    const readFocusable = (): void =>
      setScrollerFocusable(rows.querySelector(FOCUSABLE_SELECTOR) === null)
    if (typeof ResizeObserver === 'undefined' || typeof MutationObserver === 'undefined') {
      fit()
      readFocusable()
      return
    }
    const resize = new ResizeObserver(fit)
    let watched: HTMLElement[] = []
    const track = (): void => {
      const leading = listRows().slice(0, SETTINGS_GROUP_SCROLL_ROW_LIMIT + 1)
      for (const row of watched) {
        if (!leading.includes(row)) {
          resize.unobserve(row)
        }
      }
      for (const row of leading) {
        if (!watched.includes(row)) {
          resize.observe(row)
        }
      }
      watched = leading
      fit()
    }
    const childrenObserver = new MutationObserver(track)
    childrenObserver.observe(rows, { childList: true })
    track()
    const controls = new MutationObserver(readFocusable)
    controls.observe(rows, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled', 'tabindex', 'href', 'contenteditable']
    })
    readFocusable()
    return () => {
      childrenObserver.disconnect()
      controls.disconnect()
      resize.disconnect()
    }
  }, [])
  return (
    <div
      data-settings-scroll-rows=""
      className={cn(SETTINGS_GROUP_BLEED_CLASS, 'relative @container')}
    >
      <div
        ref={scrollerRef}
        data-settings-scroller=""
        {...(scrollerFocusable ? { tabIndex: 0, role: 'group', 'aria-label': label } : {})}
        className="peer scrollbar-sleek scroll-py-3 overflow-y-auto overscroll-contain outline-none"
      >
        <div ref={rowsRef} className="ps-5 pe-[max(0px,calc(1.25rem_-_100cqi_+_100%))]">
          {children}
        </div>
      </div>
      {scrollerFocusable ? (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-1 start-3 end-3 rounded-md peer-focus-visible:outline-2 peer-focus-visible:-outline-offset-2 peer-focus-visible:outline-ring"
        />
      ) : null}
    </div>
  )
}

export function SettingsGroupSubsection({
  id,
  title,
  description,
  action,
  children
}: {
  id?: string
  title: React.ReactNode
  description?: React.ReactNode
  action?: React.ReactNode
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <div id={id} className="border-t border-border pt-4">
      <SettingsSubsectionHeader
        className="items-center pb-3"
        title={title}
        description={description}
        action={action}
      />
      {children}
    </div>
  )
}
