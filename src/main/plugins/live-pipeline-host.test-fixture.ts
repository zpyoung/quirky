import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { PROJECT, recordedRuns } from '../../../plugins/pipelines/src/history/recorded-run-fixture'
import { reportRunChanges } from '../../../plugins/pipelines/src/worker-live-runs'
import { IDENTITIES, liveResourceHost } from './live-resource-host.test-fixture'

export const OTHER_PROJECT = 'project:other'
export const PIPELINES = 'quirky.pipelines'
const invocationSchema = z.object({ kind: z.literal('plugin'), projectKeys: z.tuple([z.string()]) })

/** The manifest a plugin of this repo ships with. */
export function shippedManifest(path: string): Record<string, unknown> {
  const file = new URL(`../../../${path}/quirky-plugin.json`, import.meta.url)
  const text = readFileSync(file, 'utf8').replace('__FIRST_V2_HOST__', '2.0.0')
  return z.record(z.string(), z.unknown()).parse(JSON.parse(text))
}

/** The host with the real Pipelines manifest, run store and change signals. Needs fake timers. */
export function livePipelineHost() {
  const host = liveResourceHost()
  host.identities.current = {
    ...IDENTITIES,
    projects: ['p1', 'other'].map((id) => ({ id, displayName: id, sourceRepoIds: [] }))
  }
  const projects = [PROJECT, OTHER_PROJECT]
  const provider = host.install(shippedManifest('plugins/pipelines'), projects)
  const recorded = recordedRuns({
    onRunChanges: (changes) =>
      reportRunChanges(
        {
          liveResources: {
            changed: async (signal) => {
              await provider.call('liveResources.changed', signal)
              return null
            }
          }
        },
        changes
      )
  })
  host.hooks.answer = ({ type, key, since }) => {
    const { invocation } = host.calls.at(-1) ?? {}
    const [inProject] = invocationSchema.parse(invocation).projectKeys
    return recorded.read(type, key, since, { inProject })
  }
  return { host, recorded }
}
