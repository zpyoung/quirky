import type { PreloadApi } from '../../src/preload/api-types'

type PreviewHost = {
  preflight: Pick<PreloadApi['preflight'], 'detectAgents' | 'detectRemoteAgents'>
  ui: Pick<PreloadApi['ui'], 'onRichMarkdownContextCommand'>
  runtime: Pick<PreloadApi['runtime'], 'cancelCall'>
  app: Pick<PreloadApi['app'], 'onKeyboardLayoutChanged'>
}

const noop = (): void => {}

export function installPreviewHost(): void {
  if (typeof window === 'undefined' || window.api != null) {
    return
  }

  const host: PreviewHost = {
    preflight: {
      detectAgents: async () => [],
      detectRemoteAgents: async () => []
    },
    ui: { onRichMarkdownContextCommand: () => noop },
    runtime: { cancelCall: noop },
    app: { onKeyboardLayoutChanged: () => noop }
  }

  // Storybook runs hook cleanups before unmounting the renderer. Keep this
  // stateless baseline alive for React teardown; stories own their overrides.
  Object.defineProperty(window, 'api', { configurable: true, writable: true, value: host })
}
