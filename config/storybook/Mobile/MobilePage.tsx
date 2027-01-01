import { storyEnvironment } from '../environment'
import type { MobileFixtureOptions } from './route-data'

export type MobilePageProps = MobileFixtureOptions & {
  globals?: Record<string, unknown>
  width?: number
  height?: number
}

/** The iframe starts the whole mobile app, which the default wait of one second can miss in CI. */
export const MOBILE_PAGE_READY = { timeout: 10_000 }

const emptyGlobals: Record<string, unknown> = {}

export function MobilePage({
  route,
  globals = emptyGlobals,
  state,
  pane = 'terminal',
  preview = 'markdown',
  width = 390,
  height = 844
}: MobilePageProps) {
  const { theme, workspace, connection, data, content } = storyEnvironment(globals)
  const scenario = new URLSearchParams({
    route,
    state: state ?? (connection === 'offline' || connection === 'reconnecting' ? connection : data),
    pane,
    preview,
    theme,
    workspace,
    content,
    wide: String(width >= 768)
  }).toString()
  // The shipped router rewrites its own URL. Only trusted app/fixture code runs here;
  // the sandbox still withholds top navigation, popups and form submission.
  return (
    <iframe
      key={scenario}
      title={`Quirky mobile: ${route}`}
      src={`/storybook-mobile/index.html#${scenario}`}
      sandbox="allow-scripts allow-same-origin"
      referrerPolicy="no-referrer"
      style={{ display: 'block', width, maxWidth: '100%', height, border: 0 }}
    />
  )
}
