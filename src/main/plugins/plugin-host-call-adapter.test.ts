import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { allowsPluginV2Call } from './plugin-host-call-adapter'

const manifest = pluginManifestSchema.parse(
  JSON.parse(
    readFileSync(
      join(import.meta.dirname, '../../../plugins/project-resources/quirky-plugin.json'),
      'utf8'
    ).replace('__FIRST_V2_HOST__', '2.0.0')
  )
)
const opens = (url: string, kind: 'desktop' | 'paired-device' = 'desktop') =>
  allowsPluginV2Call(
    manifest,
    'shell.openExternal',
    { url },
    { viaPanel: true, caller: { kind, subject: 'viewer' } }
  )

it('opens a web link from a panel only for someone at this computer', () => {
  expect(opens('https://example.test/guide')).toBe(true)
  expect(opens('https://example.test/guide', 'paired-device')).toBe(false)
})

it.each(['file:///etc/hosts', 'quirky://resources/res_1', 'javascript:alert(1)'])(
  'never opens %s from a panel',
  (url) => expect(opens(url)).toBe(false)
)
