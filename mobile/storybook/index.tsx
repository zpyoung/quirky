import { createRoot } from 'react-dom/client'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { applyMobileColorScheme, colors } from '../src/theme/mobile-theme'

const presentations = {
  home: () => import('./home'),
  settings: () => import('./settings'),
  diagnostics: () => import('./diagnostics'),
  pairing: () => import('./pairing'),
  attention: () => import('./attention'),
  shell: () => import('./shell')
}

function isPresentation(group: string): group is keyof typeof presentations {
  return Object.hasOwn(presentations, group)
}

async function mount(): Promise<void> {
  const scenario = new URLSearchParams(location.hash.slice(1))
  const group = scenario.get('group')
  const state = scenario.get('state')
  const container = document.getElementById('root')
  if (!container || group === null || !isPresentation(group) || state === null) {
    throw new Error('Missing mobile Storybook presentation')
  }

  const scheme = scenario.get('theme') === 'light' ? 'light' : 'dark'
  applyMobileColorScheme(scheme)
  document.documentElement.style.colorScheme = scheme
  document.body.style.backgroundColor = colors.bgBase
  // Load styles and screen code after applying the palette. This standalone frame has no host
  // or OS chrome; dimensions come from the actual iframe viewport, not the desktop window.
  const { default: Presentation } = await presentations[group]()
  createRoot(container).render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight },
        insets: { top: 0, right: 0, bottom: 0, left: 0 }
      }}
    >
      <Presentation state={state} />
    </SafeAreaProvider>
  )
}

void mount()
