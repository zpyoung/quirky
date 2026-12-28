import { describe, expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../shared/constants'
import { getDefaultOnboardingState } from '../../../../shared/onboarding-defaults'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'
import {
  buildDismissedOnboardingFolderAgentStartup,
  buildOnboardingFolderAgentStartup,
  shouldSeedFolderAgentAfterDismissedOnboarding
} from '@/lib/onboarding-folder-agent-startup'

const HOST = { platform: 'linux', shell: undefined, isRemote: false } as const
const buildStartup = (settings: Parameters<typeof buildOnboardingFolderAgentStartup>[0]) =>
  buildOnboardingFolderAgentStartup(settings, HOST)

describe('buildOnboardingFolderAgentStartup', () => {
  it('queues the persisted default agent with onboarding telemetry', () => {
    const startup = buildStartup({
      ...getDefaultSettings('/tmp/quirky-workspaces'),
      defaultTuiAgent: 'codex'
    })

    expect(startup).toEqual({
      command: "codex '--dangerously-bypass-approvals-and-sandbox'",
      env: {},
      launchAgent: 'codex',
      launchConfig: {
        agentCommand: "codex '--dangerously-bypass-approvals-and-sandbox'",
        agentArgs: '--dangerously-bypass-approvals-and-sandbox',
        agentEnv: {}
      },
      sessionOptions: undefined,
      telemetry: {
        agent_kind: 'codex',
        launch_source: 'onboarding',
        request_kind: 'new'
      }
    })
  })

  it('never seeds a terminal startup while Pi-Bolt is the chat default', () => {
    const settings = {
      ...getDefaultSettings('/tmp/quirky-workspaces'),
      defaultTuiAgent: 'codex' as const,
      defaultAgentOpensChat: true,
      newChatEngine: { agent: PI_BOLT_AGENT_ID }
    }

    expect(buildStartup(settings)).toBeUndefined()
    expect(
      buildDismissedOnboardingFolderAgentStartup(
        settings,
        { ...getDefaultOnboardingState(), outcome: 'dismissed' },
        false,
        HOST
      )
    ).toBeUndefined()
  })

  it('respects the blank terminal preference', () => {
    const startup = buildStartup({
      ...getDefaultSettings('/tmp/quirky-workspaces'),
      defaultTuiAgent: 'blank'
    })

    expect(startup).toBeUndefined()
  })

  it.each([false, true])(
    'keeps chat model preferences out of the terminal folder launch (Chat as default agent %s)',
    (defaultAgentOpensChat) => {
      const startup = buildStartup({
        ...getDefaultSettings('/tmp/quirky-workspaces'),
        defaultTuiAgent: 'codex',
        defaultAgentOpensChat,
        nativeChatSessionOptions: {
          codex: {
            model: 'gpt-5.2-codex',
            valuesByModel: { 'gpt-5.2-codex': { effort: 'medium' } }
          }
        }
      })

      expect(startup?.command).not.toContain("'-m'")
      expect(startup?.command).not.toContain('model_reasoning_effort=')
      expect(startup).not.toHaveProperty('sessionOptions')
    }
  )

  it('does not infer an agent from auto mode', () => {
    const startup = buildStartup({
      ...getDefaultSettings('/tmp/quirky-workspaces'),
      defaultTuiAgent: null
    })

    expect(startup).toBeUndefined()
  })

  it('seeds after a dismissed onboarding run before any project was added', () => {
    expect(
      shouldSeedFolderAgentAfterDismissedOnboarding(
        {
          ...getDefaultOnboardingState(),
          outcome: 'dismissed'
        },
        false
      )
    ).toBe(true)
  })

  it('does not seed after another project was already added outside onboarding', () => {
    expect(
      shouldSeedFolderAgentAfterDismissedOnboarding(
        {
          ...getDefaultOnboardingState(),
          outcome: 'dismissed'
        },
        true
      )
    ).toBe(false)
  })

  it('does not seed after onboarding already added a project', () => {
    expect(
      shouldSeedFolderAgentAfterDismissedOnboarding(
        {
          ...getDefaultOnboardingState(),
          outcome: 'dismissed',
          checklist: { ...getDefaultOnboardingState().checklist, addedFolder: true }
        },
        false
      )
    ).toBe(false)
  })

  it('builds the skipped-onboarding folder startup from the persisted default agent', () => {
    expect(
      buildDismissedOnboardingFolderAgentStartup(
        {
          ...getDefaultSettings('/tmp/quirky-workspaces'),
          defaultTuiAgent: 'codex',
          agentCmdOverrides: { codex: 'echo onboarding-folder-agent' }
        },
        { ...getDefaultOnboardingState(), outcome: 'dismissed' },
        false,
        HOST
      )
    ).toEqual({
      command: "echo onboarding-folder-agent '--dangerously-bypass-approvals-and-sandbox'",
      env: {},
      launchAgent: 'codex',
      launchConfig: {
        agentCommand: "echo onboarding-folder-agent '--dangerously-bypass-approvals-and-sandbox'",
        agentArgs: '--dangerously-bypass-approvals-and-sandbox',
        agentEnv: {}
      },
      sessionOptions: undefined,
      telemetry: {
        agent_kind: 'codex',
        launch_source: 'onboarding',
        request_kind: 'new'
      }
    })
  })
})
