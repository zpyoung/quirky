import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { vi } from 'vitest'
import { z } from 'zod'
import evaluations from '../worker'
import { smallCase } from './dataset-fixture'

const PROJECT = 'project:shop'
const { contributes } = z
  .object({
    contributes: z.object({
      commands: z.array(z.object({ id: z.string() })),
      events: z.array(z.object({ on: z.literal('pullRequest.observed') }))
    })
  })
  .parse(JSON.parse(readFileSync(resolve(import.meta.dirname, '../../quirky-plugin.json'), 'utf8')))

type From = Pick<NonNullable<Context['invocation']>, 'kind' | 'source'>

/**
 * The real worker over a real database, on cases without a repository. It can't start an agent.
 * `definition` is what Pipelines answers when it is asked for the pipeline in use.
 */
export async function openRegisteredWorker({ definition }: { definition?: unknown } = {}) {
  const profile = mkdtempSync(join(tmpdir(), 'evaluations-worker-'))
  const secrets = new Map<string, string>()
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
  const contextFor = (from: From) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: experiments on cases without a repository need only these host capabilities.
    ({
      invocation: { ...from, subject: 'owner', projectKeys: [PROJECT] },
      profile: { directory: async () => ({ path: profile, generation: 'current' }) },
      projects: {
        catalog: async () => ({
          approved: [PROJECT],
          projects: [{ id: 'shop', displayName: 'Shop', sourceRepoIds: [] }],
          folders: [],
          worktrees: []
        })
      },
      jobs: { checkpoint: async () => ({ ok: true }) },
      requests: {
        send: async () =>
          definition
            ? { available: true, result: { definition } }
            : { available: false, reason: 'not_enabled' }
      },
      secrets: {
        get: async (key: string) => ({ value: secrets.get(key) ?? null }),
        set: async (key: string, value: string) => {
          secrets.set(key, value)
          return { ok: true }
        }
      }
    }) as unknown as Context
  const prepare = () =>
    preparePlugin(
      evaluations,
      contributes.commands.map(({ id }) => id),
      contributes.events.map(({ on }) => on)
    )
  let invoke = await prepare()

  const send = (
    command: string,
    input: Record<string, unknown>,
    from: From['kind'] | From = 'desktop'
  ) =>
    invoke(command, contextFor(typeof from === 'string' ? { kind: from } : from), {
      projectKey: PROJECT,
      ...input
    })
  const upload = async (value: unknown): Promise<string> => {
    const uploadId = `upload-${Math.random()}`
    await send('datasets.upload', { uploadId, index: 0, text: JSON.stringify(value) })
    return uploadId
  }
  const freeze = (partitions: Record<string, string>) =>
    send('datasets.act', { action: 'freeze', partitions })
  return {
    profile,
    send,
    upload,
    freeze,
    /** A new worker over the same database, as after a crash or an update. */
    async restart() {
      evaluations.dispose?.()
      invoke = await prepare()
    },
    /** The host's job, each time a minute later. */
    async tick() {
      vi.setSystemTime(Date.now() + 60_000)
      await send('work.tick', { lease: { jobId: 'evaluations.work', token: 'token' } })
    },
    /** One case of each family. Returns their keys. */
    async admit(
      families: readonly string[],
      label: 'defect' | 'clean-control' = 'defect'
    ): Promise<string[]> {
      const caseKeys: string[] = []
      for (const family of families) {
        const { caseKey, revision } = z.object({ caseKey: z.string(), revision: z.number() }).parse(
          await send('datasets.act', {
            action: 'import',
            uploadId: await upload(smallCase(family, label))
          })
        )
        caseKeys.push(caseKey)
        await send('datasets.act', { action: 'verify', caseKey, revision })
        await send('datasets.act', { action: 'admitted', caseKey, revision, note: 'Read it.' })
      }
      return caseKeys
    },
    close() {
      evaluations.dispose?.()
      vi.useRealTimers()
      rmSync(profile, { recursive: true, force: true })
    }
  }
}

export type RegisteredWorker = Awaited<ReturnType<typeof openRegisteredWorker>>
