import {
  createClaudeStructuredLaunchResolver,
  sharedSkillLaunchFixture,
  TEST_QUIRKY_BUNDLE_LINKS,
  TEST_SHARED_SKILL_BUNDLE
} from '../runtime/structured-agent-launch-composition.test-support'
import type { PrepareSharedSkills } from '../native-chat/shared-skills/shared-skill-launch'
import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionJournalIdentity } from '../../shared/agent-session-journal-types'
import { agentSessionRecordFixture } from '../native-chat/agent-session-record-test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import {
  NATIVE_CHAT_SCRATCH_DIR_ENV,
  type NativeChatVisualsLaunch
} from '../native-chat/native-chat-visuals-delivery'
import {
  CLAUDE_CLI_FLAG_PROBE_KILL_AFTER_MS,
  CLAUDE_PLUGIN_DIR_FLAG,
  type ClaudeCliFlag
} from './claude-cli-flag-support'

const SESSION_ID = 'quirky-session-visuals'
const VISUALS: NativeChatVisualsLaunch = {
  folder: '/state/chat-scratch/abc',
  skill: { pluginDir: '/app/native-chat-visuals', skillsRoot: '/app/native-chat-visuals/skills' }
}

const record = agentSessionRecordFixture({ sessionId: SESSION_ID })
const IDENTITY: AgentSessionJournalIdentity = {
  sessionId: SESSION_ID,
  workspaceId: 'workspace-1',
  hostId: LOCAL_EXECUTION_HOST_ID,
  agent: 'claude',
  providerHandle: null
}

function launch(options: {
  prepareVisuals?: (sessionId: string) => Promise<NativeChatVisualsLaunch | null>
  prepareSharedSkills?: PrepareSharedSkills
  supports?: (flag: ClaudeCliFlag, launch: unknown, budgetMs?: number) => Promise<boolean>
  launchArgs?: string[]
  env?: Record<string, string>
  attachmentDirectory?: string
}) {
  return createClaudeStructuredLaunchResolver({
    store: { getRecord: () => record, pinLaunchDirectory: vi.fn() },
    resolveWorkspacePath: async (id) => `/repos/${id}`,
    resolveCommand: () => '/usr/local/bin/claude',
    resolveAuthPolicy: () => ({ account: 'system' }),
    resolveLaunchArgs: () => options.launchArgs ?? [],
    resolveEnv: () => options.env ?? {},
    hasTranscript: async () => false,
    ...(options.attachmentDirectory ? { attachmentDirectory: options.attachmentDirectory } : {}),
    ...(options.supports ? { cliFlags: { supports: options.supports } } : {}),
    ...(options.prepareVisuals ? { prepareVisuals: options.prepareVisuals } : {}),
    ...(options.prepareSharedSkills ? { prepareSharedSkills: options.prepareSharedSkills } : {})
  })({ identity: IDENTITY })
}

describe('a Claude chat launch with inline visuals', () => {
  it('loads the skill plugin, grants the chat folder beside the user directories, and names it', async () => {
    const prepareVisuals = vi.fn(async () => VISUALS)
    const resolved = await launch({
      prepareVisuals,
      supports: async (flag) => flag === CLAUDE_PLUGIN_DIR_FLAG,
      launchArgs: ['--add-dir', '/shared/notes']
    })
    expect(prepareVisuals).toHaveBeenCalledWith(SESSION_ID)
    expect(resolved.options.plugins).toEqual([{ type: 'local', path: VISUALS.skill.pluginDir }])
    expect(resolved.options.additionalDirectories).toEqual(['/shared/notes', VISUALS.folder])
    expect(resolved.env?.[NATIVE_CHAT_SCRATCH_DIR_ENV]).toBe(VISUALS.folder)
  })

  it.each([
    {
      name: 'prepared visuals',
      visuals: VISUALS,
      directories: ['/shared/notes', '/state/agent-session-attachments', VISUALS.folder]
    },
    {
      name: 'unavailable visuals',
      visuals: null,
      directories: ['/shared/notes', '/state/agent-session-attachments']
    }
  ])('keeps user folders and attachment access with $name', async ({ visuals, directories }) => {
    const resolved = await launch({
      prepareVisuals: async () => visuals,
      supports: async (flag) => flag === CLAUDE_PLUGIN_DIR_FLAG,
      launchArgs: ['--add-dir', '/shared/notes'],
      attachmentDirectory: '/state/agent-session-attachments'
    })
    expect(resolved.options.additionalDirectories).toEqual(directories)
  })

  it('still grants and names the folder when the CLI cannot load a plugin by path', async () => {
    const resolved = await launch({
      prepareVisuals: async () => VISUALS,
      supports: async () => false
    })
    expect(resolved.options).not.toHaveProperty('plugins')
    expect(resolved.options.additionalDirectories).toEqual([VISUALS.folder])
    expect(resolved.env?.[NATIVE_CHAT_SCRATCH_DIR_ENV]).toBe(VISUALS.folder)
  })

  it('without a prepared folder, grants nothing and drops a folder inherited from another chat', async () => {
    const resolved = await launch({
      prepareVisuals: async () => null,
      supports: async () => true,
      env: { [NATIVE_CHAT_SCRATCH_DIR_ENV]: '/state/chat-scratch/other-chat' }
    })
    expect(resolved.options).not.toHaveProperty('plugins')
    expect(resolved.options).not.toHaveProperty('additionalDirectories')
    expect(resolved.env).not.toHaveProperty(NATIVE_CHAT_SCRATCH_DIR_ENV)
  })

  it('never asks about the plugin flag on a host that delivers no visuals', async () => {
    const supports = vi.fn(async (_flag: ClaudeCliFlag) => true)
    const resolved = await launch({ supports })
    expect(supports.mock.calls.map(([flag]) => flag)).not.toContain(CLAUDE_PLUGIN_DIR_FLAG)
    expect(resolved.options).not.toHaveProperty('plugins')
  })

  it('waits for the version up to the probe kill time for the plugin, never the short budget', async () => {
    const supports = vi.fn(
      async (_flag: ClaudeCliFlag, _launch: unknown, _budgetMs?: number) => true
    )
    await launch({ prepareVisuals: async () => VISUALS, supports })
    expect(supports).toHaveBeenCalledWith(
      CLAUDE_PLUGIN_DIR_FLAG,
      expect.objectContaining({ command: '/usr/local/bin/claude' }),
      CLAUDE_CLI_FLAG_PROBE_KILL_AFTER_MS
    )
  })

  it('asks for readable thinking again once the plugin check has learned the version', async () => {
    let versionKnown = false
    const supports = vi.fn(async (flag: ClaudeCliFlag, _launch: unknown, budgetMs?: number) => {
      if (flag === CLAUDE_PLUGIN_DIR_FLAG) {
        versionKnown = true
        return true
      }
      // The first thinking check gave up at its short budget; the re-check reads the cached answer.
      return versionKnown && budgetMs !== undefined
    })
    const resolved = await launch({ prepareVisuals: async () => VISUALS, supports })
    expect(resolved.options.plugins).toHaveLength(1)
    expect(resolved.options.extraArgs).toMatchObject({ 'thinking-display': 'summarized' })
  })

  it('never re-asks for thinking on a host without visuals', async () => {
    const supports = vi.fn(
      async (_flag: ClaudeCliFlag, _launch: unknown, _budgetMs?: number) => false
    )
    await launch({ supports })
    expect(supports).toHaveBeenCalledTimes(1)
  })

  describe('with shared skills', () => {
    const delivering = () =>
      vi.fn<PrepareSharedSkills>(async ({ channel }) =>
        sharedSkillLaunchFixture({ engine: 'claude', channel, delivered: channel === 'claude' })
      )

    it('adds the bundle folder and its plugins beside the visuals plugin and folder', async () => {
      const prepareSharedSkills = delivering()
      const resolved = await launch({
        prepareVisuals: async () => VISUALS,
        prepareSharedSkills,
        supports: async (flag) => flag === CLAUDE_PLUGIN_DIR_FLAG
      })
      expect(prepareSharedSkills).toHaveBeenCalledWith(
        expect.objectContaining({
          channel: 'claude',
          quirkySkillsRoot: VISUALS.skill.skillsRoot,
          accountHomes: { claude: expect.any(String) }
        })
      )
      expect(resolved.options.additionalDirectories).toEqual([
        VISUALS.folder,
        TEST_SHARED_SKILL_BUNDLE.claudeAddDir
      ])
      expect(resolved.options.plugins).toEqual([
        { type: 'local', path: VISUALS.skill.pluginDir },
        ...TEST_SHARED_SKILL_BUNDLE.claudePluginDirs.map((path) => ({ type: 'local', path }))
      ])
    })

    it('asks about the plugin flag, and delivers the bundle alone, on a chat without visuals', async () => {
      const supports = vi.fn(async (flag: ClaudeCliFlag) => flag === CLAUDE_PLUGIN_DIR_FLAG)
      const resolved = await launch({ prepareSharedSkills: delivering(), supports })
      expect(supports.mock.calls.map(([flag]) => flag)).toContain(CLAUDE_PLUGIN_DIR_FLAG)
      expect(resolved.options.additionalDirectories).toEqual([
        TEST_SHARED_SKILL_BUNDLE.claudeAddDir
      ])
      expect(resolved.options.plugins).toEqual(
        TEST_SHARED_SKILL_BUNDLE.claudePluginDirs.map((path) => ({ type: 'local', path }))
      )
    })

    it('hands a CLI that cannot load plugins by path nothing and records the chat as pick-to-use', async () => {
      const prepareSharedSkills = delivering()
      const resolved = await launch({
        prepareVisuals: async () => VISUALS,
        prepareSharedSkills,
        supports: async () => false
      })
      expect(prepareSharedSkills.mock.calls.map(([input]) => input.channel)).toEqual([
        'claude',
        'none'
      ])
      expect(prepareSharedSkills.mock.calls[1]?.[0].noChannelReason).toBe('cli-version')
      expect(resolved.options).not.toHaveProperty('plugins')
      expect(resolved.options.additionalDirectories).toEqual([VISUALS.folder])
    })

    it('loads the filtered Quirky plugin instead of the shipped one once a Quirky skill is switched off', async () => {
      const resolved = await launch({
        prepareVisuals: async () => VISUALS,
        prepareSharedSkills: async ({ channel }) =>
          sharedSkillLaunchFixture({
            engine: 'claude',
            channel,
            delivered: true,
            quirkyFiltered: 'built'
          }),
        supports: async (flag) => flag === CLAUDE_PLUGIN_DIR_FLAG
      })
      expect(resolved.options.plugins).toEqual([
        { type: 'local', path: TEST_QUIRKY_BUNDLE_LINKS.pluginDir },
        ...TEST_SHARED_SKILL_BUNDLE.claudePluginDirs.map((path) => ({ type: 'local', path }))
      ])
    })

    it('loads no Quirky plugin when the filtered set could not be built', async () => {
      const resolved = await launch({
        prepareVisuals: async () => VISUALS,
        prepareSharedSkills: async ({ channel }) =>
          sharedSkillLaunchFixture({
            engine: 'claude',
            channel,
            delivered: false,
            quirkyFiltered: 'unbuilt'
          }),
        supports: async (flag) => flag === CLAUDE_PLUGIN_DIR_FLAG
      })
      expect(resolved.options).not.toHaveProperty('plugins')
      expect(resolved.env?.[NATIVE_CHAT_SCRATCH_DIR_ENV]).toBe(VISUALS.folder)
    })

    it('never asks about the plugin flag when nothing is delivered', async () => {
      const supports = vi.fn(async (_flag: ClaudeCliFlag) => true)
      await launch({
        prepareSharedSkills: async ({ channel }) =>
          sharedSkillLaunchFixture({ engine: 'claude', channel, delivered: false }),
        supports
      })
      expect(supports.mock.calls.map(([flag]) => flag)).not.toContain(CLAUDE_PLUGIN_DIR_FLAG)
    })

    it('starts the chat without shared skills when none can be prepared', async () => {
      const resolved = await launch({
        prepareSharedSkills: async () => null,
        supports: async () => true
      })
      expect(resolved.options).not.toHaveProperty('plugins')
      expect(resolved.options).not.toHaveProperty('additionalDirectories')
    })
  })
})
