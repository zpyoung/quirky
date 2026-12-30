import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { AppearancePane } from '@/components/settings/AppearancePane'
import { useGhosttyImport } from '@/components/settings/useGhosttyImport'
import { useWarpThemeImport } from '@/components/settings/useWarpThemeImport'
import type { GhosttyImportPreview } from '../../../src/shared/ghostty-import-preview'
import { storyEnvironment } from '../environment'
import { useInterfaceFixture, useInterfaceSettings } from './interface-data'

type ImportState = 'ready' | 'missing' | 'busy' | 'failed'

const importArgs = {
  ready: { importState: 'ready' },
  missing: { importState: 'missing' },
  busy: { importState: 'busy' },
  failed: { importState: 'failed' }
} satisfies { [State in ImportState]: { importState: State } }

type AppearanceFixtureApi = {
  ui: Pick<Window['api']['ui'], 'getZoomLevel' | 'onTerminalZoom' | 'set'>
  appThemeBackground: Pick<
    NonNullable<Window['api']['appThemeBackground']>,
    'hasImage' | 'onChanged' | 'choose' | 'remove'
  >
  settings: Pick<Window['api']['settings'], 'previewGhosttyImport' | 'previewWarpThemeImport'>
}

function AppearanceFixture({ dark, importState }: { dark: boolean; importState: ImportState }) {
  const { settings, updateSettings } = useInterfaceSettings()
  const ghostty = useGhosttyImport(updateSettings, settings)
  const warpThemes = useWarpThemeImport(updateSettings, settings)
  const ready = useInterfaceFixture(() => {
    let zoom = 0
    let onZoom: (() => void) | undefined
    let image = true
    let onBackgroundChange: (() => void) | undefined
    let previewCount = 0
    return {
      store: { settingsSearchQuery: '', appearanceAccordionDeepLink: null },
      api: {
        ui: {
          getZoomLevel: () => zoom,
          onTerminalZoom: (callback) => {
            onZoom = () => callback('reset')
            return () => {
              onZoom = undefined
            }
          },
          set: async (patch) => {
            zoom = patch.uiZoomLevel ?? zoom
            onZoom?.()
          }
        },
        appThemeBackground: {
          hasImage: async () => image,
          onChanged: (callback) => {
            onBackgroundChange = callback
            return () => {
              onBackgroundChange = undefined
            }
          },
          choose: async () => ({ status: 'invalid-image' }),
          remove: async () => {
            image = false
            onBackgroundChange?.()
          }
        },
        settings: {
          previewGhosttyImport: async (): Promise<GhosttyImportPreview> => {
            previewCount += 1
            const empty = { found: false, diff: {}, unsupportedKeys: [] }
            if (importState === 'busy') {
              return new Promise(() => {})
            }
            if (importState === 'failed' && previewCount === 1) {
              return { ...empty, error: 'The Ghostty config could not be parsed.' }
            }
            if (importState === 'missing') {
              return empty
            }
            return {
              found: true,
              configPath: '/home/story/.config/ghostty/config',
              diff: { terminalFontSize: 17 },
              unsupportedKeys: []
            }
          },
          previewWarpThemeImport: async (source) => ({
            found: false,
            canceled: source.kind === 'chooseFile',
            themes: [],
            skippedFiles: []
          })
        }
      } satisfies AppearanceFixtureApi
    }
  })
  return ready ? (
    <div className="mx-auto max-w-4xl p-6">
      <AppearancePane
        settings={settings}
        updateSettings={updateSettings}
        applyTheme={(theme) => updateSettings({ theme })}
        fontSuggestions={['Inter', 'System UI']}
        terminalFontSuggestions={['JetBrains Mono', 'Menlo']}
        systemPrefersDark={dark}
        ghostty={ghostty}
        warpThemes={warpThemes}
      />
    </div>
  ) : null
}

const meta = {
  title: 'Settings/Appearance',
  component: AppearancePane,
  decorators: [
    (Story) => (
      <div className="settings-view-shell bg-background">
        <Story />
      </div>
    )
  ],
  render: (_args, { globals, id }) => (
    <AppearanceFixture
      key={id}
      dark={storyEnvironment(globals).theme === 'dark'}
      {...importArgs.ready}
    />
  )
} satisfies Meta<typeof AppearancePane>
export default meta
type Story = StoryObj

export const InterfaceTheme: Story = {
  play: async ({ canvas, userEvent }) => {
    const group = within(await canvas.findByRole('radiogroup', { name: 'Theme' }))
    const light = group.getByRole('radio', { name: 'Light' })
    await userEvent.click(light)
    await expect(light).toBeChecked()
    await waitFor(() =>
      expect(canvas.getByRole('button', { name: /Window & Sidebar/ })).toBeVisible()
    )
  }
}

export const BackgroundImage: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Remove image' }))
    const choose = await canvas.findByRole('button', { name: /Choose image/ })
    await userEvent.click(choose)
    await expect(await canvas.findByRole('alert')).toHaveTextContent('Choose a static PNG')
  }
}

export const WarpThemesMissing: Story = {
  play: async ({ canvas, userEvent, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body)
    await userEvent.click(await canvas.findByRole('button', { name: 'Import from Warp' }))
    await waitFor(() =>
      expect(
        within(body.getByRole('dialog')).getByText('No custom Warp themes found.')
      ).toBeVisible()
    )
  }
}

export const GhosttyImport: Story = {
  play: async ({ canvas, userEvent, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Import from Ghostty' }))
    const body = within(canvasElement.ownerDocument.body)
    const dialog = within(await body.findByRole('dialog'))
    await userEvent.click(await dialog.findByRole('button', { name: 'Apply Changes' }))
    await waitFor(() =>
      expect(within(body.getByRole('dialog')).getByText('Import complete')).toBeVisible()
    )
  }
}

export const GhosttyConfigMissing: Story = {
  render: () => <AppearanceFixture dark {...importArgs.missing} />,
  play: async ({ canvas, userEvent, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Import from Ghostty' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(body.getByText('No Ghostty config found on this system.')).toBeVisible()
    )
  }
}

export const GhosttyImportBusy: Story = {
  render: () => <AppearanceFixture dark {...importArgs.busy} />,
  play: async ({ canvas, userEvent, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Import from Ghostty' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(within(body.getByRole('dialog')).getByText('Loading preview…')).toBeVisible()
    )
  }
}

export const GhosttyImportFailed: Story = {
  render: () => <AppearanceFixture dark {...importArgs.failed} />,
  play: async ({ canvas, userEvent, canvasElement }) => {
    const open = await canvas.findByRole('button', { name: 'Import from Ghostty' })
    const body = within(canvasElement.ownerDocument.body)
    await userEvent.click(open)
    await waitFor(() =>
      expect(body.getByText('The Ghostty config could not be parsed.')).toBeVisible()
    )
    await userEvent.click(body.getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(body.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
    await userEvent.click(open)
    await waitFor(() => expect(body.getByRole('button', { name: 'Apply Changes' })).toBeVisible())
  }
}
