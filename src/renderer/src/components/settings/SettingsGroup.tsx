import type React from 'react'
import { cn } from '@/lib/utils'
import { SettingsScrollList } from './SettingsScrollList'
import { SettingsSubsectionHeader } from './SettingsFormControls'

const SETTINGS_GROUP_INSET_CLASS = 'px-5'
export const SETTINGS_GROUP_BLEED_CLASS = '-mx-5'
export const SETTINGS_GROUP_ROW_BLEED_CLASS = '-mx-5 px-5'
export const SETTINGS_GROUP_NESTED_INSET_CLASS = 'pl-5'

type SettingsGroupProps = {
  title?: React.ReactNode
  description?: React.ReactNode
  action?: React.ReactNode
  children?: React.ReactNode
  className?: string
  bodyClassName?: string
  scrollLabel?: string
  bodyRef?: React.Ref<HTMLDivElement>
  id?: string
  onHeaderClick?: (event: React.MouseEvent<HTMLDivElement>) => void
}

export function SettingsGroup({
  id,
  title,
  description,
  action,
  children,
  className,
  bodyClassName,
  scrollLabel,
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
      {scrollLabel ? <SettingsScrollList label={scrollLabel}>{body}</SettingsScrollList> : body}
    </div>
  )
  return (
    <section data-settings-group="" className={cn('space-y-3', className)}>
      {title ? (
        <SettingsGroupHeader
          title={title}
          description={description}
          action={action}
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
  className,
  onClick
}: Pick<SettingsGroupProps, 'title' | 'description' | 'action' | 'className'> & {
  onClick?: (event: React.MouseEvent<HTMLDivElement>) => void
}): React.JSX.Element {
  return (
    <div className={cn('flex items-end justify-between gap-3 px-1', className)} onClick={onClick}>
      <div className="min-w-0 space-y-1">
        <h3 data-settings-group-heading="" className="text-base font-semibold leading-tight">
          {title}
        </h3>
        {description ? (
          <p data-settings-group-description="" className="text-xs text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  )
}

export function SettingsGroupNestedRows({
  children
}: {
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      className={cn(
        SETTINGS_GROUP_NESTED_INSET_CLASS,
        'divide-y divide-border border-t border-border'
      )}
    >
      {children}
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
