import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '../../src/renderer/src/components/ui/button'
import { Input } from '../../src/renderer/src/components/ui/input'
import { contrastRatio } from '../../src/shared/terminal-title-contrast'

const pairs = [
  ['background', 'foreground'],
  ['card', 'card-foreground'],
  ['popover', 'popover-foreground'],
  ['primary', 'primary-foreground'],
  ['secondary', 'secondary-foreground'],
  ['muted', 'muted-foreground'],
  ['accent', 'accent-foreground'],
  ['destructive', 'destructive-foreground'],
  ['sidebar', 'sidebar-foreground'],
  ['status-warning-background', 'status-warning-foreground']
] as const

const typeSamples = [
  ['text-xl', 'Workspace overview'],
  ['text-sm', 'Review workspace changes'],
  ['text-xs', 'Updated just now'],
  ['text-2xs', 'SECTION LABEL'],
  ['text-3xs', 'METADATA'],
  ['font-mono text-xs', 'src/renderer/src']
] as const

const spacingSamples = [
  ['w-1', '1'],
  ['w-2', '2'],
  ['w-3', '3'],
  ['w-4', '4'],
  ['w-6', '6'],
  ['w-8', '8']
] as const

const edgeSamples = [
  ['border-border rounded-sm', '--border / sm'],
  ['border-input rounded-md', '--input / md'],
  ['border-ring rounded-xl', '--ring / xl']
] as const

const elevationSamples = [
  ['shadow-none', 'Hairline'],
  ['shadow-xs', 'Subtle lift'],
  ['shadow-floating', 'Floating']
] as const

function applyLightTokens(panel: HTMLElement) {
  // A descendant never matches :root. Reapply the renderer's base declarations
  // here so the light swatch doesn't inherit a dark preview document's palette.
  for (const sheet of panel.ownerDocument.styleSheets) {
    if (sheet.href && new URL(sheet.href).origin !== panel.ownerDocument.location.origin) {
      continue
    }
    for (const rule of sheet.cssRules) {
      if (
        !(rule instanceof CSSStyleRule) ||
        !rule.selectorText.split(',').some((selector) => selector.trim() === ':root')
      ) {
        continue
      }
      for (let index = 0; index < rule.style.length; index++) {
        const property = rule.style.item(index)
        if (property.startsWith('--')) {
          panel.style.setProperty(property, rule.style.getPropertyValue(property))
        }
      }
    }
  }
}

function measureContrast(panel: HTMLElement) {
  const canvas = panel.ownerDocument.createElement('canvas')
  canvas.width = canvas.height = 1
  const pixel = canvas.getContext('2d', { willReadFrequently: true })
  if (!pixel) {
    return []
  }

  // Rasterizing in the browser converts CSS color spaces to sRGB and composites
  // translucent surfaces (e.g. warning) before measuring their contrast.
  function sample(context: CanvasRenderingContext2D, color: string) {
    context.fillStyle = color
    context.fillRect(0, 0, 1, 1)
    const [r, g, b] = context.getImageData(0, 0, 1, 1).data
    return { r, g, b }
  }
  const base = getComputedStyle(panel).backgroundColor
  return Array.from(panel.querySelectorAll('[data-token-pair]'), (swatch) => {
    const { backgroundColor, color } = getComputedStyle(swatch)
    pixel.clearRect(0, 0, 1, 1)
    pixel.fillStyle = base
    pixel.fillRect(0, 0, 1, 1)
    const background = sample(pixel, backgroundColor)
    return contrastRatio(sample(pixel, color), background)
  })
}

function Specimens({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 content-start gap-2">
      <h3 className="text-xs font-semibold">{title}</h3>
      {children}
    </div>
  )
}

function ThemePanel({ theme }: { theme: 'dark' | 'light' }) {
  const heading = useId()
  const field = useId()
  const panel = useRef<HTMLElement>(null)
  const [ratios, setRatios] = useState<number[]>([])
  const [pressed, setPressed] = useState(false)
  const dark = theme === 'dark'

  useLayoutEffect(() => {
    const element = panel.current
    if (element) {
      if (!dark) {
        applyLightTokens(element)
      }
      setRatios(measureContrast(element))
    }
  }, [dark])

  return (
    <section
      ref={panel}
      aria-labelledby={heading}
      data-native-chat-scheme={theme}
      className={`${dark ? 'dark ' : ''}grid min-w-0 content-start gap-4 rounded-xl border border-border bg-background p-4 text-foreground`}
      style={{ colorScheme: theme }}
    >
      <h2 id={heading} className="border-b border-border pb-3 text-xl font-semibold">
        {dark ? 'Dark' : 'Light'}
      </h2>
      <Specimens title="Semantic colors and contrast">
        <ul className="grid gap-1.5">
          {pairs.map(([surface, ink], index) => (
            <li
              key={surface}
              data-token-pair
              className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-md border border-border px-2.5 py-1.5 text-2xs"
              style={{ backgroundColor: `var(--${surface})`, color: `var(--${ink})` }}
            >
              <div className="flex min-w-0 flex-wrap gap-x-2 font-mono break-all">
                <code>--{surface}</code>
                <code>--{ink}</code>
              </div>
              <span className="shrink-0 font-semibold tabular-nums">
                {ratios[index] === undefined ? 'Unavailable' : `${ratios[index].toFixed(2)}:1`}
              </span>
            </li>
          ))}
        </ul>
      </Specimens>
      <div className="grid gap-4 border-t border-border pt-4 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2">
        <Specimens title="Typography">
          <ul className="grid gap-1.5">
            {typeSamples.map(([utility, sample]) => (
              <li key={utility} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className={utility}>{sample}</span>
                <code className="text-3xs text-muted-foreground">{utility.split(' ')[0]}</code>
              </li>
            ))}
          </ul>
        </Specimens>
        <Specimens title="Spacing">
          <ul aria-label="Multiples of the spacing unit" className="grid gap-1.5">
            {spacingSamples.map(([utility, step]) => (
              <li key={step} className="flex items-center gap-2 text-2xs">
                <code className="w-4 text-muted-foreground">{step}×</code>
                <span aria-hidden="true" className={`${utility} h-1.5 rounded-full bg-primary`} />
              </li>
            ))}
          </ul>
        </Specimens>
        <Specimens title="Borders and radii">
          <ul className="grid gap-1.5">
            {edgeSamples.map(([utility, label]) => (
              <li
                key={label}
                className={`${utility} border bg-card px-2 py-1 font-mono text-2xs text-card-foreground`}
              >
                {label}
              </li>
            ))}
          </ul>
        </Specimens>
        <Specimens title="Shadows">
          <ul className="grid gap-1.5">
            {elevationSamples.map(([utility, label]) => (
              <li
                key={label}
                className={`${utility} rounded-md border border-border bg-card px-2 py-1 text-2xs text-card-foreground`}
              >
                {label}
              </li>
            ))}
          </ul>
        </Specimens>
      </div>
      <div className="border-t border-border pt-4">
        <Specimens title="Interactive states">
          <p className="text-xs text-muted-foreground">
            Hover the toggle or press Tab to see its focus ring.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              aria-pressed={pressed}
              className="aria-pressed:bg-secondary aria-pressed:text-secondary-foreground"
              onClick={() => setPressed((previous) => !previous)}
            >
              Toggle sample
            </Button>
            <Button type="button" size="sm" variant="outline" disabled>
              Disabled
            </Button>
          </div>
          <label htmlFor={field} className="text-2xs text-muted-foreground">
            Input sample
          </label>
          <Input id={field} placeholder="Type to try" />
        </Specimens>
      </div>
    </section>
  )
}

export function TokenGallery() {
  return (
    <main className="h-dvh overflow-auto bg-muted font-sans text-foreground">
      <div className="mx-auto grid max-w-7xl gap-3 p-3 sm:p-4">
        <header className="grid gap-1">
          <h1 className="text-xl font-semibold">Renderer tokens</h1>
          <p className="text-xs text-muted-foreground">
            Compare the same surfaces and controls in both themes. Ratios are calculated from the
            rendered colors.
          </p>
        </header>
        <div className="grid items-start gap-3 md:grid-cols-2">
          <ThemePanel theme="dark" />
          <ThemePanel theme="light" />
        </div>
      </div>
    </main>
  )
}
