import { storyEnvironment } from '../environment'

export type ShellSceneProps = {
  group: 'home' | 'settings' | 'diagnostics' | 'pairing' | 'attention' | 'shell'
  state: string
  globals?: Record<string, unknown>
  width?: number
  height?: number
}

const emptyGlobals: Record<string, unknown> = {}

export function ShellScene({
  group,
  state,
  globals = emptyGlobals,
  width = 390,
  height = 844
}: ShellSceneProps) {
  const { theme } = storyEnvironment(globals)
  const scenario = new URLSearchParams({ group, state, theme }).toString()
  return (
    <iframe
      key={scenario}
      title={`Quirky mobile shell: ${group}`}
      src={`/storybook-mobile/shell/index.html#${scenario}`}
      sandbox="allow-scripts allow-same-origin"
      referrerPolicy="no-referrer"
      style={{ display: 'block', width, maxWidth: '100%', height, border: 0 }}
    />
  )
}
