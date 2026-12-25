// The chat view guide's resource example: a card made from a saved address, and the fallback card
// for every answer that carries no data. Reopening starts from the address and today's access.

import { beforeEach, expect, it } from 'vitest'
import { readResourceAddress } from '../../packages/plugin-sdk/live-resources'
import { VIEW_PRODUCER_EXAMPLES } from '../../shared/view-spec/view-producer-examples'
import type { ViewSpec } from '../../shared/view-spec/view-spec-types'
import { validateViewSpec } from '../../shared/view-spec/view-spec-validation'
import {
  BUILD,
  FOLDER,
  liveResourceHost,
  opened,
  providerManifest,
  readerManifest,
  type LiveResourceHost,
  type LiveResourceReader
} from './live-resource-host.test-fixture'

const FALLBACK = VIEW_PRODUCER_EXAMPLES['resource-unavailable'].spec

let host: LiveResourceHost
let reader: LiveResourceReader

beforeEach(() => {
  host = liveResourceHost()
  host.install(providerManifest())
  reader = host.install(readerManifest())
})

async function cardFrom(address: unknown): Promise<ViewSpec> {
  const result = await reader.open({ resource: address }).catch(() => null)
  if (result?.status !== 'open' || result.frame.kind !== 'snapshot') {
    return FALLBACK
  }
  const items = result.frame.records.flatMap(({ value }) =>
    Object.entries(value)
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
      .map(([key, text]) => ({ key, value: text }))
  )
  return { title: 'Build', root: { type: 'kv', props: { items } } }
}

it('shows the values a saved address opens today', async () => {
  const { address } = await opened(reader)
  host.source.set(BUILD.key, { title: 'Nightly', status: 'passed' })

  const card = await cardFrom(address)

  expect(validateViewSpec(card)).toEqual({ ok: true, spec: card })
  expect(card.root.props?.items).toEqual([
    { key: 'title', value: 'Nightly' },
    { key: 'status', value: 'passed' }
  ])
})

it.each<[string, (host: LiveResourceHost) => void]>([
  ['the reader lost its project', ({ grants }) => void (grants['lab.board'] = [FOLDER])],
  ['the reader is no longer approved', ({ denied }) => void denied.add('lab.board')],
  ['the provider was removed', (rig) => rig.uninstall(BUILD.provider)],
  ['the resource was deleted', ({ source }) => void source.builds.delete(BUILD.key)],
  [
    'the provider fails',
    ({ hooks }) =>
      void (hooks.answer = () => {
        throw new Error('build database is locked')
      })
  ]
])('falls back with no value from before when %s', async (_reason, change) => {
  const { address } = await opened(reader)
  expect(await cardFrom(address)).not.toEqual(FALLBACK)

  change(host)

  expect(await cardFrom(address)).toEqual(FALLBACK)
})

it.each(['grant', 'subscription', 'cursor', 'html', 'worker'])(
  'refuses a saved address with a %s added to it',
  async (added) => {
    const { address } = await opened(reader)
    const tampered = { ...address, [added]: 'x' }

    expect(readResourceAddress(tampered)).toEqual({ ok: false, reason: 'malformed' })
    await expect(reader.open({ resource: tampered })).rejects.toThrow()
  }
)
