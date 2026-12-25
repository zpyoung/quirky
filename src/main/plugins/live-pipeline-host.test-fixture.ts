import { readFileSync } from 'node:fs'
import { vi } from 'vitest'
import { z } from 'zod'
import {
  PROJECT,
  recordedRuns,
  RUN
} from '../../../plugins/pipelines/src/history/recorded-run-fixture'
import { LIVE_RUN_TYPES } from '../../../plugins/pipelines/src/history/live-run-records'
import {
  deriveRunDelivery,
  RUN_DELIVERY_TYPE
} from '../../../plugins/pipelines/src/history/run-delivery'
import { reportRunChanges } from '../../../plugins/pipelines/src/worker-live-runs'
import {
  applyResourceFrame,
  type ResourceFrame,
  type ResourceView
} from '../../packages/plugin-sdk/live-resources'
import {
  liveResourceNextResult,
  liveResourceSubscribeResult
} from '../../shared/plugins/live-resources'
import {
  IDENTITIES,
  liveResourceHost,
  readerManifest,
  type LiveResourceHost,
  type LiveResourceReader
} from './live-resource-host.test-fixture'

export const OTHER_PROJECT = 'project:other'
export const PIPELINES = 'quirky.pipelines'
const invocationSchema = z.object({ kind: z.literal('plugin'), projectKeys: z.tuple([z.string()]) })

/** The manifest a plugin of this repo ships with. */
export function shippedManifest(path: string): Record<string, unknown> {
  const file = new URL(`../../../${path}/quirky-plugin.json`, import.meta.url)
  const text = readFileSync(file, 'utf8').replace('__FIRST_V2_HOST__', '2.0.0')
  return z.record(z.string(), z.unknown()).parse(JSON.parse(text))
}

const pipelines = z.looseObject({
  contributes: z.looseObject({
    liveResources: z.array(z.looseObject({ type: z.string(), consumers: z.array(z.string()) }))
  })
})

/** Pipelines as shipped, except for which plugins may read the types in `consumers`. */
export function pipelinesFor(consumers: Record<string, string[]>) {
  const manifest = pipelines.parse(shippedManifest('plugins/pipelines'))
  const { contributes } = manifest
  const liveResources = contributes.liveResources.map((resource) => ({
    ...resource,
    consumers: consumers[resource.type] ?? resource.consumers
  }))
  return { ...manifest, contributes: { ...contributes, liveResources } }
}

/** The host with the real Pipelines manifest, run store and change signals. Needs fake timers. */
export function livePipelineHost(options?: Parameters<typeof liveResourceHost>[0]) {
  const host = liveResourceHost(options)
  host.identities.current = {
    ...IDENTITIES,
    projects: ['p1', 'other'].map((id) => ({ id, displayName: id, sourceRepoIds: [] }))
  }
  const projects = [PROJECT, OTHER_PROJECT]
  let provider = host.install(shippedManifest('plugins/pipelines'), projects)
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
  host.hooks.derive = deriveRunDelivery
  host.hooks.answer = ({ type, key, since }) => {
    const { invocation } = host.calls.at(-1) ?? {}
    const [inProject] = invocationSchema.parse(invocation).projectKeys
    return recorded.read(type, key, since, { inProject })
  }
  return {
    host,
    recorded,
    /** Reloads Pipelines, whose changes come from the new copy from then on. */
    installPipelines(manifest: object) {
      provider = host.install(manifest, projects)
    }
  }
}

export const DESKTOP = {
  kind: 'desktop' as const,
  subject: 'owner',
  projectKeys: [PROJECT, OTHER_PROJECT]
}

/** A plugin that asks for every kind of run data. What it gets is up to Pipelines. */
export function installRunReader(
  host: LiveResourceHost,
  publisher: string,
  id: string,
  projects = [PROJECT]
) {
  const types = [...LIVE_RUN_TYPES, RUN_DELIVERY_TYPE]
  const liveResourceReads = types.map((type) => ({ pluginKey: PIPELINES, type, schemas: [1] }))
  return host.install(
    { ...readerManifest(id), publisher, contributes: { liveResourceReads } },
    projects
  )
}

export const subscribeToRun = async (
  reader: LiveResourceReader,
  type: string,
  { projectKey = PROJECT, key = RUN } = {}
) =>
  liveResourceSubscribeResult.parse(
    await reader.call(
      'liveResources.subscribe',
      { projectKey, resource: { provider: PIPELINES, type, key } },
      DESKTOP
    )
  )

/** Follows the recorded run through a plugin's own calls. Needs fake timers. */
export async function followRunResource(reader: LiveResourceReader, type: string) {
  const opened = await subscribeToRun(reader, type)
  if (opened.status !== 'subscribed') {
    throw new Error(opened.reason)
  }
  const { subscription } = opened
  const resource = { provider: PIPELINES, type, key: RUN, projectKey: PROJECT }
  const frames: ResourceFrame[] = []
  let view: ResourceView | null = null
  /** What the next call brings: a kind of frame, `closed:<reason>`, `waiting` or `ended`. */
  const next = async (waitMs = 1_000): Promise<string> => {
    const input = { projectKey: PROJECT, subscription, waitMs }
    const [settled] = await Promise.allSettled([
      reader.call('liveResources.next', input, DESKTOP),
      vi.advanceTimersByTimeAsync(waitMs)
    ])
    if (settled.status === 'rejected') {
      throw settled.reason
    }
    const answer = liveResourceNextResult.parse(settled.value)
    if (answer.status !== 'frame') {
      return answer.status
    }
    frames.push(answer.frame)
    const result = applyResourceFrame(view, answer.frame, { resource, schemas: [1] })
    if (result.status === 'refused') {
      throw new Error(result.reason)
    }
    view = result.status === 'updated' ? result.view : null
    return result.status === 'closed' ? `closed:${result.reason}` : answer.frame.kind
  }
  return {
    frames,
    next,
    view: () => view,
    records: () => view?.records ?? null,
    release: () =>
      reader.call('liveResources.release', { projectKey: PROJECT, subscription }, DESKTOP),
    /** Takes every frame up to now and gives the summary that is left on screen. */
    async latest(): Promise<unknown> {
      while (['snapshot', 'change'].includes(await next())) {}
      return view?.records.get('summary') ?? null
    }
  }
}
