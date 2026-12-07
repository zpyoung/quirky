import { mkdir, mkdtemp, realpath, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentChatPermissionMode } from '../../shared/agent-chat-permission-mode'
import { agentSessionRecordFixture } from '../../shared/agent-session-record.test-fixture'
import { closeProviderTimelineRigs } from '../native-chat/agent-session-timeline/provider-timeline-assembler-test-support'
import { RUNTIME_RELEASE_RECEIPT } from '../node-runtime/managed-runtime-release'
import { createAcpStructuredLaunchResolver } from '../runtime/structured-agent-launch-composition.test-support'
import { GROK, openAcpAdapterRig } from './acp-structured-adapter.test-support'
import type { AcpLaunchSpec } from './acp-launch-specs'
import type { AcpStructuredLaunchPartDeps } from './acp-structured-launch-resolution'

afterEach(() => closeProviderTimelineRigs())

/** A Grok spec whose server Quirky manages, a launcher for it, and how to install its release. */
async function managedGrok(
  extra: Partial<AcpLaunchSpec> = {},
  probeVersion?: AcpStructuredLaunchPartDeps['probeVersion']
) {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'quirky-acp-managed-'))
  const homePath = join(dataDirectory, 'home')
  const localBin = join(homePath, '.local', 'bin')
  await mkdir(localBin, { recursive: true })
  const command = `quirky-managed-${basename(dataDirectory)}`
  const root = join(dataDirectory, 'agent-runtimes', 'grok')
  const pin = {
    version: '1.0',
    url: 'https://example.test/grok-1.0.zip',
    archiveSha256: 'a'.repeat(64),
    archiveBytes: 10,
    members: [
      { path: command, sha256: 'b'.repeat(64), bytes: 6 },
      { path: 'harness', sha256: 'c'.repeat(64), bytes: 7 }
    ]
  }
  const spec: AcpLaunchSpec = {
    ...GROK,
    command,
    managedRuntime: { label: 'Grok', root: () => root, pin: () => pin },
    ...extra
  }
  const release = join(root, '1.0')
  return {
    command,
    localBin,
    release,
    spawn: async (permissionMode?: AgentChatPermissionMode) => {
      const resolveLaunch = createAcpStructuredLaunchResolver(spec, {
        store: {
          getRecord: () => ({
            ...agentSessionRecordFixture(),
            provider: 'grok',
            providerHandleChain: [],
            accountHome: { variable: 'GROK_HOME', path: join(dataDirectory, '.grok') }
          }),
          pinLaunchDirectory: vi.fn()
        },
        readJournal: () => null,
        resolveEnvironment: async () => ({ PATH: '', HOME: homePath }),
        dataDirectory,
        ...(probeVersion ? { probeVersion } : {})
      })
      const rig = await openAcpAdapterRig({
        spec,
        deps: { resolveLaunch },
        // The fake's own handler drops a `mode` option it never listed.
        script: (agent) => agent.confirmConfigOptions([])
      })
      await rig.acquire(permissionMode ? { permissionMode } : {})
      return rig.child()
    },
    install: async () => {
      await mkdir(release, { recursive: true })
      await writeFile(join(release, command), 'server', { mode: 0o755 })
      await writeFile(join(release, 'harness'), 'harness', { mode: 0o755 })
      await writeFile(
        join(release, RUNTIME_RELEASE_RECEIPT),
        JSON.stringify({
          releaseId: pin.archiveSha256,
          version: '1.0',
          platform: process.platform,
          arch: process.arch,
          members: pin.members.map(({ path, bytes }) => ({ path, bytes }))
        })
      )
    },
    cleanup: () => rm(dataDirectory, { recursive: true, force: true })
  }
}

it('starts the installed release first, else a copy beside every pinned member', async () => {
  const grok = await managedGrok()
  const launched = async () => (await grok.spawn()).launch.command
  await expect(launched()).rejects.toMatchObject({ reason: 'runtimeNotInstalled' })

  // A server without its companion beside it is no copy.
  await writeFile(join(grok.localBin, grok.command), '', { mode: 0o755 })
  await expect(launched()).rejects.toMatchObject({ reason: 'runtimeNotInstalled' })

  await grok.install()
  await writeFile(join(grok.localBin, 'harness'), '', { mode: 0o755 })
  expect(await launched()).toBe(join(grok.release, grok.command))

  await truncate(join(grok.release, grok.command), 2)
  expect(await launched()).toBe(await realpath(join(grok.localBin, grok.command)))
  await grok.cleanup()
})

it('starts the alternate program, with its own arguments and modes, only without a release', async () => {
  const alternate = `quirky-alternate-${process.pid}`
  const release = { version: '1.0.0' }
  const grok = await managedGrok(
    {
      permissionModeConfig: { values: { ask: 'server-ask', 'full-access': 'server-yolo' } },
      alternateProgram: {
        command: alternate,
        args: ({ fullAccess }) => ['acp', ...(fullAccess ? ['--approve-all'] : [])],
        permissionModeConfig: { values: { ask: 'cli-ask', 'full-access': 'cli-ask' } },
        supportsVersion: (version) => version === '2.0.0'
      }
    },
    async (_input, supports) => supports(release.version)
  )
  const program = join(grok.localBin, alternate)
  await writeFile(program, '', { mode: 0o755 })
  await expect(grok.spawn()).rejects.toThrow('structured_agent_session_unsupported')

  release.version = '2.0.0'
  const child = await grok.spawn('full-access')
  expect(child.launch).toMatchObject({
    command: program,
    args: ['acp', '--approve-all']
  })
  const modeSet = child.agent.frames.find((frame) => frame.method === 'session/set_config_option')
  expect(modeSet?.params).toMatchObject({ value: 'cli-ask' })

  await grok.install()
  expect((await grok.spawn()).launch.command).toBe(join(grok.release, grok.command))
  await grok.cleanup()
})
