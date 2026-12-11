import { afterEach, expect, it } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import { getLocalizedShortcutDefinitions } from '../settings/shortcut-groups'
import { emulatorPaneErrorMessage } from './emulator-pane-error-message'

afterEach(async () => {
  await setRendererUiLanguage('en')
})

it('localizes emulator recovery from wire codes and retains diagnostic details', async () => {
  await setRendererUiLanguage('es')
  const boot = new RuntimeRpcCallError({
    id: 'boot',
    ok: false,
    _meta: { runtimeId: 'runtime' },
    error: {
      code: 'emulator_helper_failed',
      message: 'The emulator stopped during boot.',
      data: { reason: 'android_boot_stopped', device: 'Pixel', detail: 'System image missing' }
    }
  })
  expect(emulatorPaneErrorMessage(boot, 'attach')).toBe(
    'El emulador de Android «Pixel» se detuvo antes de terminar de iniciarse.\nSystem image missing'
  )
  expect(emulatorPaneErrorMessage(new Error('emulator_input_blocked'), 'attach')).toMatch(
    /^Device Hub de Xcode está en ejecución.*vuelve a conectarlo\.$/
  )
  expect(emulatorPaneErrorMessage(new Error('Legacy host failed'), 'attach')).toMatch(
    /^No se pudo iniciar el emulador\..*\nLegacy host failed$/
  )
})

it('updates the split-right shortcut title after a locale change', async () => {
  await setRendererUiLanguage('en')
  const title = () =>
    getLocalizedShortcutDefinitions().find(({ id }) => id === 'tab.newBrowserSplitRight')?.title
  expect(title()).toBe('New browser tab in right split')
  await setRendererUiLanguage('es')
  expect(title()).toBe('Nueva pestaña del navegador en una división a la derecha')
})
