import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { runOxlintPluginOnSources } from './oxlint-plugin-test-runner.mjs'

const plugins = [
  {
    pluginName: 'design-system-quality',
    pluginPath: path.resolve('config/oxlint-plugins/design-system-quality.mjs'),
    rules: {
      'design-system-quality/no-arbitrary-typography': 'warn',
      'design-system-quality/no-undocumented-shadow': 'warn',
      'design-system-quality/no-unreplaced-focus-removal': 'warn',
      'design-system-quality/require-accessible-name': 'warn',
      'design-system-quality/require-reduced-motion': 'warn'
    }
  },
  {
    pluginName: 'mobile-design-tokens',
    pluginPath: path.resolve('config/oxlint-plugins/mobile-design-tokens.mjs'),
    rules: { 'mobile-design-tokens/no-hardcoded-mobile-color': 'warn' }
  }
]

const violations = [
  ['arbitrary px size', 'export const X = () => <p className="truncate text-[13px]" />'],
  ['arbitrary tracking', 'export const X = () => <p className="tracking-[0.08em]" />'],
  ['arbitrary numeric weight', 'export const X = () => <p className="font-[450]" />'],
  [
    'arbitrary shadow',
    'export const X = () => <div className="shadow-[0_10px_24px_rgba(0,0,0,0.18)]" />'
  ],
  ['undocumented shadow-lg', 'export const X = () => <div className="shadow-lg" />'],
  ['bare outline-none', 'export const X = () => <div className="outline-none" />'],
  [
    'outline offset without a focus indicator',
    'export const X = () => <button className="focus-visible:outline-none focus-visible:outline-offset-2">Save</button>'
  ],
  [
    'ring offset without a focus indicator',
    'export const X = () => <button className="focus-visible:outline-none focus-visible:ring-offset-2">Save</button>'
  ],
  [
    'cn split focus without replacement',
    "export const X = () => <div className={cn('outline-none', ok && 'hover:bg-accent')} />"
  ],
  ['icon-sized Button', 'export const X = () => <Button size="icon"><Settings /></Button>'],
  ['native icon button', 'export const X = () => <button type="button"><X /></button>'],
  [
    'empty aria-label',
    'export const X = () => <Button size="icon-sm" aria-label=""><Plus /></Button>'
  ],
  [
    'null aria-label',
    'export const X = () => <Button size="icon-sm" aria-label={null}><Plus /></Button>'
  ],
  [
    'blank aria-labelledby',
    'export const X = () => <button aria-labelledby="  "><Plus /></button>'
  ],
  [
    'blank template-literal aria-labelledby',
    'export const X = () => <button aria-labelledby={`  `}><Plus /></button>'
  ],
  ['bare animate-spin', 'export const X = () => <Loader2 className="animate-spin" />'],
  ['bare transition-transform', 'export const X = () => <div className="transition-transform" />'],
  ['smooth scroll', "export const X = (el) => el.scrollIntoView({ behavior: 'smooth' })"],
  ['mobile hex style', "export const styles = { container: { backgroundColor: '#16171b' } }"],
  [
    'mobile ternary colors',
    "export const styles = { label: { color: scheme === 'dark' ? '#eceef2' : '#1b1d22' } }"
  ],
  ['mobile jsx color prop', 'export const X = () => <Activity color="#6fb3ff" />'],
  ['mobile palette object with a color key', "export const status = { error: { color: '#f00' } }"]
]

const accepted = [
  [
    'named steps and token values',
    'export const X = () => <p className="text-2xs text-xs text-sm text-[length:var(--text-settings-detail)] tracking-[0.05em]" />'
  ],
  [
    'documented shadows',
    'export const X = () => <><div className="border shadow-xs" /><div className="shadow-floating" /><div className="shadow-none" /></>'
  ],
  [
    'focus ring directly and via cn split',
    "export const X = () => <><div className=\"outline-none focus-visible:ring-2 focus-visible:ring-ring\" /><div className={cn('focus-visible:outline-none', ok && 'focus-visible:ring-2')} /></>"
  ],
  [
    'focus outline with an offset',
    'export const X = () => <button className="outline-none focus-visible:outline-2 focus-visible:outline-offset-2">Save</button>'
  ],
  [
    'className call spread may provide a focus indicator',
    "export const X = (focusClasses) => <button className={cn('outline-none', ...focusClasses)}>Save</button>"
  ],
  [
    'unresolved className reference bails out',
    "const ROW = 'outline-none'\nexport const X = () => <div className={ROW} />"
  ],
  [
    'icon Button with label',
    'export const X = () => <Button size="icon" aria-label="Settings"><Settings /></Button>'
  ],
  [
    'icon Button with a static label reference',
    'export const X = () => <><span id="settings">Settings</span><Button size="icon" aria-labelledby="settings"><Settings /></Button></>'
  ],
  [
    'dynamic aria-labelledby may name the button',
    'export const X = ({ labelId }) => <Button size="icon" aria-labelledby={labelId}><Settings /></Button>'
  ],
  [
    'sr-only text names the button',
    'export const X = () => <button type="button"><Settings /><span className="sr-only">Settings</span></button>'
  ],
  [
    'dynamic children may render a name',
    'export const X = ({ label }) => <button type="button">{label}</button>'
  ],
  [
    'mobile palette token',
    "import { colors } from '../theme/mobile-theme'\nexport const styles = { container: { backgroundColor: colors.bgPanel } }"
  ],
  [
    'mobile shadowColor is elevation plumbing',
    "export const styles = { card: { shadowColor: '#000', elevation: 4 } }"
  ],
  [
    'categorical palette array has no color keys',
    "const REPO_COLORS = ['#8b5cf6', '#3b82f6']\nexport const X = () => REPO_COLORS"
  ],
  [
    'reduced-motion treatments',
    'export const X = () => <><Loader2 className="animate-spin motion-reduce:hidden" /><div className="motion-safe:animate-spin" /><div className="transition-transform motion-reduce:transition-none" /></>'
  ]
]

const countBySource = new Map()
beforeAll(() => {
  const sources = [...violations, ...accepted].map(([, source]) => source)
  for (const source of sources) {
    countBySource.set(source, 0)
  }
  for (const plugin of plugins) {
    runOxlintPluginOnSources({ ...plugin, sources }).forEach((diagnostics, index) => {
      countBySource.set(sources[index], countBySource.get(sources[index]) + diagnostics.length)
    })
  }
})

describe('design-system-quality oxlint plugins', () => {
  it.each(violations)('reports %s', (_name, source) => {
    expect(countBySource.get(source)).toBe(1)
  })

  it.each(accepted)('accepts %s', (_name, source) => {
    expect(countBySource.get(source)).toBe(0)
  })
})
