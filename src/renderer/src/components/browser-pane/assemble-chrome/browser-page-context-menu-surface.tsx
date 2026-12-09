import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/app-keyboard-router'
import {
  BrowserPageContextMenuItems,
  type BrowserPageContextMenuItemsProps
} from './browser-page-context-menu-items'

export function BrowserPageContextMenuSurface({
  testId,
  ...props
}: BrowserPageContextMenuItemsProps & { testId: string }): React.JSX.Element {
  const { menu, onClose } = props
  const menuRef = useRef<HTMLDivElement>(null)
  const readItems = useCallback(
    () =>
      Array.from(
        menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ??
          []
      ),
    []
  )

  useEffect(() => {
    const escape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    addAppKeyListener('keydown', escape)
    return () => removeAppKeyListener('keydown', escape)
  }, [onClose])

  useEffect(() => {
    if (!menuRef.current?.contains(document.activeElement)) {
      readItems()[0]?.focus()
    }
  }, [menu, readItems])

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const items = readItems()
    if (items.length === 0) {
      return
    }
    const active = document.activeElement
    const current = active instanceof HTMLButtonElement ? items.indexOf(active) : -1
    let next: number
    if (event.key === 'ArrowDown') {
      next = (current + 1) % items.length
    } else if (event.key === 'ArrowUp') {
      next = (current <= 0 ? items.length : current) - 1
    } else if (event.key === 'Home') {
      next = 0
    } else if (event.key === 'End') {
      next = items.length - 1
    } else {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    items[next]?.focus()
  }

  useLayoutEffect(() => {
    const element = menuRef.current
    if (!element) {
      return
    }
    const { x, y } = menu
    element.style.left = `${x}px`
    element.style.top = `${y}px`
    const rect = element.getBoundingClientRect()
    // Fixed portals can still inherit a containing-block offset; align the rendered bounds to the cursor.
    const left = rect.right > window.innerWidth ? x - rect.width : x
    const top = rect.bottom > window.innerHeight ? y - rect.height : y
    element.style.left = `${Math.max(0, left) + x - rect.left}px`
    element.style.top = `${Math.max(0, top) + y - rect.top}px`
  }, [menu])

  return createPortal(
    <>
      <div className="fixed inset-0 z-50" onPointerDown={onClose} />
      <div
        ref={menuRef}
        role="menu"
        aria-orientation="vertical"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        data-testid={testId}
        style={{ left: menu.x, top: menu.y }}
        className="scrollbar-sleek fixed z-50 max-h-screen min-w-52 overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-floating"
      >
        <BrowserPageContextMenuItems {...props} />
      </div>
    </>,
    document.body
  )
}
