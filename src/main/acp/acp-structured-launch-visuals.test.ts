import {
  createAcpStructuredLaunchResolver,
  sharedSkillLaunchFixture,
  TEST_QUIRKY_BUNDLE_LINKS,
  TEST_SHARED_SKILL_BUNDLE
} from '../runtime/structured-agent-launch-composition.test-support'
import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import { agentSessionRecordFixture } from '../../shared/agent-session-record.test-fixture'
import { nativeChatSkillEngineFor } from '../../shared/native-chat-shared-skills'
import type { PrepareSharedSkills } from '../native-chat/shared-skills/shared-skill-launch'
import { NATIVE_CHAT_SCRATCH_DIR_ENV } from '../native-chat/native-chat-visuals-delivery'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import { acpLaunchSpecFor, type AcpLaunchSpec } from './acp-launch-specs'

const SKILL = { pluginDir: '/app/plugin', skillsRoot: '/app/plugin/skills' }
const FOLDER = '/state/chat-scratch/0123'
const identity = {
  sessionId: 'session-alpha-1',
  workspaceId: 'workspace-1',
  hostId: 'local',
  providerHandle: null
}

function record(spec: AcpLaunchSpec): AgentSessionRecord {
  const accountHome: AgentSessionRecord['accountHome'] =
    spec.agent === 'opencode'
      ? { kind: 'opencode', locator: { kind: 'unmanaged' } }
      : spec.agent === 'omp'
        ? { variable: 'PI_CODING_AGENT_DIR', path: '/home/user/.omp/agent' }
        : { variable: 'GROK_HOME', path: '/home/user/.grok' }
  return {
    ...agentSessionRecordFixture(),
    provider: spec.agent,
    providerHandleChain: [],
    accountHome
  }
}

function resolve(
  agent: string,
  options: {
    visuals?: boolean
    /** Whether the chat's shared skills have something to deliver through the bundle. */
    sharedSkills?: boolean
    version?: string
    inheritedEnv?: NodeJS.ProcessEnv
    launchEnv?: Record<string, string>
    deps?: Partial<Parameters<typeof createAcpStructuredLaunchResolver>[1]>
    spec?: Partial<AcpLaunchSpec>
  } = {}
) {
  const spec = { ...acpLaunchSpecFor(agent)!, ...options.spec }
  const probeVersion = vi.fn<
    NonNullable<Parameters<typeof createAcpStructuredLaunchResolver>[1]['probeVersion']>
  >(async (_input, supports) => supports(options.version ?? '1.0.46'))
  const prepareVisuals = vi.fn(async () =>
    options.visuals === false ? null : { folder: FOLDER, skill: SKILL }
  )
  const prepareSharedSkills = vi.fn<PrepareSharedSkills>(async ({ channel }) =>
    sharedSkillLaunchFixture({
      engine: nativeChatSkillEngineFor(agent),
      channel,
      delivered: channel !== 'none'
    })
  )
  const logger = { warn: vi.fn(), error: vi.fn() }
  const launch = createAcpStructuredLaunchResolver(spec, {
    store: { getRecord: () => record(spec), pinLaunchDirectory: vi.fn() },
    readJournal: () => null,
    resolveWorkspacePath: async () => '/repo/worktree',
    resolveEnvironment: async () => ({ PATH: '/usr/bin', HOME: '/home/user' }),
    resolveLaunchEnv: () => options.launchEnv ?? {},
    resolveCommand: (command) => `/resolved/${command}`,
    inheritedEnv: options.inheritedEnv ?? {},
    probeVersion,
    prepareVisuals,
    ...(options.sharedSkills ? { prepareSharedSkills } : {}),
    logger,
    ...options.deps
  })({ identity: { ...identity, agent } })
  return { launch, probeVersion, prepareVisuals, prepareSharedSkills, logger }
}

describe('ACP launch visuals', () => {
  it("gives Grok the plugin folder and the chat's visuals folder", async () => {
    const launch = await resolve('grok').launch
    expect(launch.args).toEqual(['agent', '--plugin-dir', SKILL.pluginDir, 'stdio'])
    expect(launch.env[NATIVE_CHAT_SCRATCH_DIR_ENV]).toBe(FOLDER)
    expect(launch.envToDelete).not.toContain(NATIVE_CHAT_SCRATCH_DIR_ENV)
  })

  it('starts a Grok too old for --plugin-dir without visuals, never naming an inherited folder', async () => {
    const { launch, logger } = resolve('grok', {
      version: '1.0.10',
      inheritedEnv: { [NATIVE_CHAT_SCRATCH_DIR_ENV]: '/another/chat' }
    })
    const resolved = await launch
    expect(resolved.args).toEqual(['agent', 'stdio'])
    expect(
      resolveProviderChildEnv(resolved, { [NATIVE_CHAT_SCRATCH_DIR_ENV]: '/another/chat' })[
        NATIVE_CHAT_SCRATCH_DIR_ENV
      ]
    ).toBeUndefined()
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('cannot load skills by path'),
      expect.objectContaining({ version: '1.0.10' })
    )
  })

  it('asks Grok for its version only when the chat has visuals or skills to deliver', async () => {
    const { launch, probeVersion } = resolve('grok', { visuals: false })
    expect((await launch).args).toEqual(['agent', 'stdio'])
    expect(probeVersion).not.toHaveBeenCalled()
  })

  it("adds the skills root to OpenCode's inline config, keeping the user's own", async () => {
    const launch = await resolve('opencode', {
      version: '2.0.14',
      inheritedEnv: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ autoupdate: false }) }
    }).launch
    expect(launch.args).toEqual(['acp'])
    expect(JSON.parse(launch.env.OPENCODE_CONFIG_CONTENT)).toEqual({
      autoupdate: false,
      skills: { paths: [SKILL.skillsRoot] }
    })
    expect(launch.env[NATIVE_CHAT_SCRATCH_DIR_ENV]).toBe(FOLDER)
  })

  // OMP's settings layers (global, profile, project, overlays) replace lists, so any config of
  // Quirky's would hide the user's own skill folders; a plugin folder adds beside them.
  it("gives OMP the plugin folder, leaving the user's config files as they set them", async () => {
    const launch = await resolve('omp', {
      version: '17.0.5',
      launchEnv: { PI_CONFIG_FILES: '/user/overlay.yml' }
    }).launch
    expect(launch.args).toEqual(['acp', '--plugin-dir', SKILL.pluginDir])
    expect(launch.env.PI_CONFIG_FILES).toBe('/user/overlay.yml')
    expect(launch.env[NATIVE_CHAT_SCRATCH_DIR_ENV]).toBe(FOLDER)
  })

  it('still starts the chat when the skill cannot be prepared', async () => {
    const { launch, logger } = resolve('omp', {
      version: '17.0.5',
      spec: {
        visualsSkill: async () => {
          throw new Error('unreadable')
        }
      }
    })
    const resolved = await launch
    expect(resolved.args).toEqual(['acp'])
    expect(resolved.envToDelete).toContain(NATIVE_CHAT_SCRATCH_DIR_ENV)
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('could not be prepared'),
      expect.anything()
    )
  })

  it('still refuses a release the agent does not run structured chats on', async () => {
    await expect(resolve('omp', { version: '16.0.0' }).launch).rejects.toThrow()
  })

  describe('with shared skills', () => {
    it("repeats --plugin-dir for Quirky's plugin and the bundle, on Grok and OMP", async () => {
      const grok = resolve('grok', { sharedSkills: true })
      expect((await grok.launch).args).toEqual([
        'agent',
        '--plugin-dir',
        SKILL.pluginDir,
        '--plugin-dir',
        TEST_SHARED_SKILL_BUNDLE.pluginDir,
        'stdio'
      ])
      expect(grok.prepareSharedSkills).toHaveBeenCalledWith(
        expect.objectContaining({ channel: 'plugin-dir', quirkySkillsRoot: SKILL.skillsRoot })
      )
      const omp = await resolve('omp', { sharedSkills: true, version: '17.0.5' }).launch
      expect(omp.args).toEqual([
        'acp',
        '--plugin-dir',
        SKILL.pluginDir,
        '--plugin-dir',
        TEST_SHARED_SKILL_BUNDLE.pluginDir
      ])
    })

    it('delivers the bundle alone, with its version asked, when the chat has no visuals', async () => {
      const { launch, probeVersion } = resolve('grok', { visuals: false, sharedSkills: true })
      const resolved = await launch
      expect(resolved.args).toEqual([
        'agent',
        '--plugin-dir',
        TEST_SHARED_SKILL_BUNDLE.pluginDir,
        'stdio'
      ])
      expect(probeVersion).toHaveBeenCalledOnce()
      expect(resolved.env).not.toHaveProperty(NATIVE_CHAT_SCRATCH_DIR_ENV)
    })

    it('adds the bundle root to the inline skill paths of OpenCode after the visuals root', async () => {
      const launch = await resolve('opencode', { version: '2.0.14', sharedSkills: true }).launch
      expect(JSON.parse(launch.env.OPENCODE_CONFIG_CONTENT)).toEqual({
        skills: { paths: [SKILL.skillsRoot, TEST_SHARED_SKILL_BUNDLE.skillRoot] }
      })
    })

    it('hands a release below the gate no bundle and records the chat as pick-to-use', async () => {
      const { launch, prepareSharedSkills } = resolve('grok', {
        version: '1.0.10',
        sharedSkills: true
      })
      expect((await launch).args).toEqual(['agent', 'stdio'])
      expect(prepareSharedSkills.mock.calls.map(([input]) => input.channel)).toEqual([
        'plugin-dir',
        'none'
      ])
      expect(prepareSharedSkills.mock.calls[1]?.[0].noChannelReason).toBe('cli-version')
    })

    describe('once a Quirky skill is switched off', () => {
      const filtered =
        (agent: string): PrepareSharedSkills =>
        async ({ channel }) =>
          sharedSkillLaunchFixture({
            engine: nativeChatSkillEngineFor(agent),
            channel,
            delivered: true,
            quirkyFiltered: 'built'
          })

      it('names the filtered Quirky plugin, not the shipped one, to Grok and OMP', async () => {
        const grok = await resolve('grok', {
          deps: { prepareSharedSkills: filtered('grok') }
        }).launch
        expect(grok.args).toEqual([
          'agent',
          '--plugin-dir',
          TEST_QUIRKY_BUNDLE_LINKS.pluginDir,
          '--plugin-dir',
          TEST_SHARED_SKILL_BUNDLE.pluginDir,
          'stdio'
        ])
        const omp = await resolve('omp', {
          version: '17.0.5',
          deps: { prepareSharedSkills: filtered('omp') }
        }).launch
        expect(omp.args).toEqual([
          'acp',
          '--plugin-dir',
          TEST_QUIRKY_BUNDLE_LINKS.pluginDir,
          '--plugin-dir',
          TEST_SHARED_SKILL_BUNDLE.pluginDir
        ])
      })

      it('puts the filtered Quirky skills root in the OpenCode inline config', async () => {
        const launch = await resolve('opencode', {
          version: '2.0.14',
          deps: { prepareSharedSkills: filtered('opencode') }
        }).launch
        expect(JSON.parse(launch.env.OPENCODE_CONFIG_CONTENT)).toEqual({
          skills: {
            paths: [TEST_QUIRKY_BUNDLE_LINKS.skillRoot, TEST_SHARED_SKILL_BUNDLE.skillRoot]
          }
        })
      })

      it('gives the agent no Quirky skills when the filtered set could not be built', async () => {
        const launch = await resolve('grok', {
          deps: {
            prepareSharedSkills: async ({ channel }) =>
              sharedSkillLaunchFixture({
                engine: 'grok',
                channel,
                delivered: false,
                quirkyFiltered: 'unbuilt'
              })
          }
        }).launch
        expect(launch.args).toEqual(['agent', 'stdio'])
      })
    })

    it('starts the chat without shared skills when none can be prepared', async () => {
      const launch = await resolve('grok', {
        sharedSkills: true,
        deps: { prepareSharedSkills: async () => null }
      }).launch
      expect(launch.args).toEqual(['agent', '--plugin-dir', SKILL.pluginDir, 'stdio'])
    })
  })
})
