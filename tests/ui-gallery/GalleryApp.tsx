import React from 'react'
import { Toaster } from 'sonner'

import { cn } from '../../src/renderer/src/lib/utils'
import {
  DesktopPreview,
  type GalleryState,
  type GalleryTheme,
  type GalleryWidth
} from './DesktopPreview'
import { MobilePreview } from './MobilePreview'

const THEMES: GalleryTheme[] = ['light', 'dark']
const WIDTHS: GalleryWidth[] = ['regular', 'narrow']
const STATES: GalleryState[] = ['populated', 'long', 'empty', 'loading', 'error', 'disconnected']

const STATE_LABELS: Record<GalleryState, string> = {
  populated: 'Populated',
  long: 'Long',
  empty: 'Empty',
  loading: 'Loading',
  error: 'Error',
  disconnected: 'Disconnected'
}

function pick<T extends string>(allowed: readonly T[], value: string | null, fallback: T): T {
  return allowed.find((entry) => entry === value) ?? fallback
}

function readParam<T extends string>(name: string, allowed: readonly T[], fallback: T): T {
  const value = new URLSearchParams(window.location.search).get(name)
  return pick(allowed, value, fallback)
}

const selectClassName =
  'h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30'

export function GalleryApp(): React.JSX.Element {
  const [theme, setTheme] = React.useState<GalleryTheme>(() => readParam('theme', THEMES, 'light'))
  const [width, setWidth] = React.useState<GalleryWidth>(() =>
    readParam('width', WIDTHS, 'regular')
  )
  const [state, setState] = React.useState<GalleryState>(() =>
    readParam('state', STATES, 'populated')
  )

  React.useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
    return () => {
      document.documentElement.classList.remove('dark')
    }
  }, [theme])

  const syncUrl = (
    nextTheme: GalleryTheme,
    nextWidth: GalleryWidth,
    nextState: GalleryState
  ): void => {
    const params = new URLSearchParams({ theme: nextTheme, width: nextWidth, state: nextState })
    window.history.replaceState({}, '', `?${params.toString()}`)
  }

  const handleTheme = (next: GalleryTheme): void => {
    setTheme(next)
    syncUrl(next, width, state)
  }
  const handleWidth = (next: GalleryWidth): void => {
    setWidth(next)
    syncUrl(theme, next, state)
  }
  const handleState = (next: GalleryState): void => {
    setState(next)
    syncUrl(theme, width, next)
  }

  return (
    <div className={cn('min-h-screen bg-sidebar text-foreground', theme === 'dark' && 'dark')}>
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-background px-4 py-2">
        <h1 className="text-sm font-semibold">UI gallery</h1>
        <p className="hidden text-xs text-muted-foreground lg:block">
          Contributor-only previews of production components. Pick a deep-linkable combination:
        </p>
        <div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex items-center gap-1.5">
            <label htmlFor="gallery-theme" className="text-xs font-medium">
              Theme
            </label>
            <select
              id="gallery-theme"
              className={selectClassName}
              value={theme}
              onChange={(event) => handleTheme(pick(THEMES, event.target.value, theme))}
            >
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </div>
          <div className="flex items-center gap-1.5">
            <label htmlFor="gallery-width" className="text-xs font-medium">
              Width
            </label>
            <select
              id="gallery-width"
              className={selectClassName}
              value={width}
              onChange={(event) => handleWidth(pick(WIDTHS, event.target.value, width))}
            >
              <option value="regular">Regular</option>
              <option value="narrow">Narrow</option>
            </select>
          </div>
          <div className="flex items-center gap-1.5">
            <label htmlFor="gallery-content" className="text-xs font-medium">
              Content
            </label>
            <select
              id="gallery-content"
              className={selectClassName}
              value={state}
              onChange={(event) => handleState(pick(STATES, event.target.value, state))}
            >
              {STATES.map((entry) => (
                <option key={entry} value={entry}>
                  {STATE_LABELS[entry]}
                </option>
              ))}
            </select>
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-[1320px] flex-wrap items-start gap-x-4 gap-y-5 p-4">
        <section
          aria-label="Desktop preview"
          className={cn(
            'min-w-0',
            width === 'narrow' ? 'w-[440px] max-w-full shrink-0' : 'max-w-[880px] flex-[1_1_560px]'
          )}
        >
          <h2 className="mb-2 text-xs font-semibold tracking-[0.05em] text-muted-foreground uppercase">
            Desktop
          </h2>
          <DesktopPreview key={state} theme={theme} width={width} state={state} />
        </section>

        <section
          aria-label="Mobile preview"
          className={cn('shrink-0', width === 'narrow' ? 'w-[320px]' : 'w-[360px]', 'max-w-full')}
        >
          <h2 className="mb-2 text-xs font-semibold tracking-[0.05em] text-muted-foreground uppercase">
            Phone
          </h2>
          <div
            data-preview="mobile"
            data-theme={theme}
            data-width={width}
            data-state={state}
            className={cn(
              'min-w-0 overflow-visible rounded-xl border border-border bg-background shadow-xs',
              theme === 'dark' && 'dark'
            )}
          >
            <MobilePreview key={state} theme={theme} width={width} state={state} />
          </div>
        </section>
      </main>

      <Toaster theme={theme} position="bottom-right" closeButton />
    </div>
  )
}
