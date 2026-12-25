import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { z } from 'zod'
import { hostLoop } from '../../plugins/evaluations/src/loops/loop-scenario.fixture'
import {
  installPluginFromLocalPath,
  readPluginLockfile
} from '../../src/main/plugins/plugin-install'
import { record } from '../../src/shared/plugins/loop-history'
import { PLUGIN_V2_CONTRACTS } from '../../src/shared/plugins/plugin-manifest'

const HOST = '2.0.0'
const manifestSchema = z.looseObject({
  main: z.string(),
  requires: z.record(z.string(), z.number()),
  capabilities: z.array(z.looseObject({ kind: z.string() })),
  contributes: z.looseObject({ panels: z.array(z.looseObject({ entry: z.string() })) })
})
const shipped = manifestSchema.parse(
  JSON.parse(
    readFileSync('plugins/evaluations/quirky-plugin.json', 'utf8').replaceAll(
      '__FIRST_V2_HOST__',
      HOST
    )
  )
)

let root: string
const contracts = ['loopHistory', 'workEvidence'] as const
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'evaluations-older-host-'))
})
afterEach(() => {
  contracts.forEach((contract) => PLUGIN_V2_CONTRACTS.set(contract, 1))
  rmSync(root, { recursive: true, force: true })
})

function install(name: string, manifest: typeof shipped) {
  const sourcePath = join(root, name)
  for (const file of [manifest.main, ...manifest.contributes.panels.map(({ entry }) => entry)]) {
    mkdirSync(dirname(join(sourcePath, file)), { recursive: true })
    writeFileSync(join(sourcePath, file), '')
  }
  writeFileSync(join(sourcePath, 'quirky-plugin.json'), JSON.stringify(manifest))
  const pluginsDir = join(root, 'installed')
  mkdirSync(pluginsDir, { recursive: true })
  return installPluginFromLocalPath({ pluginsDir, sourcePath, hostVersion: HOST })
}

it.each(contracts)(
  'is refused by a host without %s, which keeps the version it has',
  async (contract) => {
    PLUGIN_V2_CONTRACTS.delete(contract)
    const requires = Object.fromEntries(
      Object.entries(shipped.requires).filter(([name]) => name !== contract)
    )
    const earlier = {
      ...shipped,
      requires,
      capabilities: shipped.capabilities.filter(({ kind }) => kind !== `${contract}:read`)
    }
    expect(await install('earlier', earlier)).toMatchObject({ ok: true })
    const before = await readPluginLockfile(join(root, 'installed'))
    expect(Object.keys(before.plugins)).toEqual(['quirky.evaluations'])

    const refused = await install('newer', shipped)
    expect(JSON.stringify(refused)).toContain(`unsupported_contract: ${contract}@1`)
    expect(await readPluginLockfile(join(root, 'installed'))).toEqual(before)

    PLUGIN_V2_CONTRACTS.set(contract, 1)
    expect(await install('newer', shipped)).toMatchObject({ ok: true })
  }
)

it('tests against a record that the host could really send', () => {
  const answer = hostLoop('a'.repeat(64))
  expect(record.safeParse(answer).error).toBeUndefined()
})
