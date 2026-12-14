import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildIssuePilot } from './issue-plugin-build'
import { prepareIssueArchive } from './issues-pilot'
import {
  launchHeadlessPairedRuntimeHost,
  type HeadlessPairedRuntimeHost
} from './headless-paired-runtime-host'

const pluginKey = 'quirky.issues'
const projectKey = 'folder:archive'
export async function withTracker(
  pairingScope: 'runtime' | 'mobile',
  exercise: (host: HeadlessPairedRuntimeHost, generation: string) => Promise<void>
) {
  const base = await mkdtemp(join(tmpdir(), 'tracker-host-'))
  try {
    const { root } = await buildIssuePilot(base)
    const host = await launchHeadlessPairedRuntimeHost({
      pairingScope,
      pinnedServePort: true,
      initialSettings: { pluginSystemEnabled: true, devPluginPaths: [root] },
      extraEnv: {
        QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
          [pluginKey]: [projectKey, 'folder:private']
        })
      },
      prepareProfile: async (dir) => {
        await prepareIssueArchive(dir)
      }
    })
    try {
      const active = async () =>
        (
          await host.client.call<
            { pluginKey: string; consentFingerprint?: string; generation?: string }[]
          >('plugins.list')
        ).result.find((p) => p.pluginKey === pluginKey)
      const reviewedFingerprint = (await active())?.consentFingerprint
      if (!reviewedFingerprint) {
        throw new Error('Tracker setup is missing')
      }
      await host.client.call('plugins.consent', {
        pluginKey,
        reviewedFingerprint,
        decision: 'approve'
      })
      const generation = (await active())?.generation
      if (!generation) {
        throw new Error('Tracker has no active generation')
      }
      await exercise(host, generation)
    } finally {
      await host.dispose()
    }
  } finally {
    await rm(base, { recursive: true, force: true })
  }
}
