import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { expect, it } from 'vitest'
import { compactMobileCatalogPlugin } from './mobile-web-language-catalog.mjs'

it('preserves translations and interpolation through the packed web catalog', async () => {
  const { outputFiles } = await esbuild.build({
    entryPoints: [fileURLToPath(new URL('../../mobile/src/i18n/mobile-i18n.ts', import.meta.url))],
    plugins: [compactMobileCatalogPlugin],
    bundle: true,
    format: 'esm',
    minify: true,
    platform: 'browser',
    tsconfigRaw: {},
    write: false
  })
  const script = Buffer.from(outputFiles[0].contents).toString('base64')
  const { translateForMobileLocale } = await import(`data:text/javascript;base64,${script}`)

  expect(translateForMobileLocale('fr', 'common.settings', 'Settings')).toBe('Paramètres')

  expect(
    translateForMobileLocale('es', 'dictation.setup.cloudModelNeedsKey', 'Needs an OpenAI key')
  ).toBe('Necesita una clave de OpenAI')
  expect(
    translateForMobileLocale(
      'zh',
      'session.useNativeChatDictation.stoppedAfterSilenceSeconds',
      'Stopped after {{seconds}} seconds of silence',
      { seconds: 4 }
    )
  ).toBe('静音 4 秒后已停止')
})
