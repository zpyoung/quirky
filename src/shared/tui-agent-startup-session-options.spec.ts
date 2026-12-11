import { describe, expect, it } from 'vitest'
import {
  buildAgentDraftLaunchPlan,
  buildAgentResumeStartupPlan,
  buildAgentStartupPlan
} from './tui-agent-startup'
import { resolveAgentLaunchCommand } from './tui-agent-launch-command'

describe('tui agent startup session options', () => {
  describe('unattended update-prompt suppression', () => {
    const codexArgs = {
      agent: 'codex',
      prompt: '',
      cmdOverrides: {},
      platform: 'darwin',
      allowEmptyPromptLaunch: true,
      agentArgs: '-c check_for_update_on_startup=true --'
    } as const
    const plain = buildAgentStartupPlan(codexArgs)

    it('adds the Codex setting before the option terminator for a verified stable release', () => {
      const plan = buildAgentStartupPlan({
        ...codexArgs,
        startupUpdateSuppression: { observedVersion: '0.153.0' }
      })
      expect(plan?.launchCommand).toBe(
        "codex '-c' 'check_for_update_on_startup=true' '-c' 'check_for_update_on_startup=false' '--'"
      )
      expect(plan?.launchConfig.agentCommand).toBe(plain?.launchCommand)
    })

    it.each([
      ['an unread release', {}],
      ['a release before the verified one', { observedVersion: '0.152.9' }],
      ['a prerelease', { observedVersion: '0.160.0-alpha.1' }]
    ])('leaves Codex unchanged for %s', (_label, request) => {
      expect(
        buildAgentStartupPlan({ ...codexArgs, startupUpdateSuppression: request })?.launchCommand
      ).toBe(plain?.launchCommand)
    })

    it('leaves Codex unchanged for a custom command or a remote host', () => {
      const request = { observedVersion: '0.153.0' }
      expect(
        buildAgentStartupPlan({
          ...codexArgs,
          cmdOverrides: { codex: 'my-codex' },
          startupUpdateSuppression: request
        })?.launchCommand
      ).toBe(
        buildAgentStartupPlan({ ...codexArgs, cmdOverrides: { codex: 'my-codex' } })?.launchCommand
      )
      expect(
        buildAgentStartupPlan({ ...codexArgs, isRemote: true, startupUpdateSuppression: request })
          ?.launchCommand
      ).toBe(buildAgentStartupPlan({ ...codexArgs, isRemote: true })?.launchCommand)
    })

    it('scopes Pi and OpenCode settings to the agent process, not the terminal or the resume record', () => {
      for (const [agent, assignment] of [
        ['pi', 'PI_SKIP_VERSION_CHECK=1'],
        ['opencode', 'OPENCODE_DISABLE_AUTOUPDATE=true']
      ] as const) {
        const args = {
          agent,
          prompt: 'work',
          cmdOverrides: {},
          platform: 'darwin',
          agentEnv: { EXAMPLE: 'keep' }
        } as const
        const plain = buildAgentStartupPlan(args)
        const plan = buildAgentStartupPlan({ ...args, startupUpdateSuppression: {} })
        expect(plan?.launchCommand).toBe(`${assignment} ${plain?.launchCommand}`)
        expect(plan?.env).toEqual({ EXAMPLE: 'keep' })
        expect(plan?.launchConfig).toEqual(plain?.launchConfig)
      }
    })

    it('leaves every provider without a verified setting on its explicit prompt-handling path', () => {
      for (const agent of [
        'claude',
        'claude-agent-teams',
        'opencode2',
        'grok',
        'kimi',
        'cursor',
        'aider',
        'antigravity'
      ] as const) {
        const args = { agent, prompt: 'work', cmdOverrides: {}, platform: 'darwin' } as const
        expect(
          buildAgentStartupPlan({
            ...args,
            startupUpdateSuppression: { observedVersion: '99.0.0' }
          })
        ).toEqual(buildAgentStartupPlan(args))
      }
    })
  })

  it('sends neither the picked model nor its options when user arguments set the model', () => {
    const plan = buildAgentStartupPlan({
      agent: 'claude',
      prompt: '',
      cmdOverrides: {},
      platform: 'linux',
      allowEmptyPromptLaunch: true,
      sessionOptions: { model: 'opus', effort: 'xhigh', fastMode: true },
      agentArgs: '--model haiku'
    })
    expect(plan?.launchCommand).toBe("claude '--model' 'haiku'")
    expect(plan?.sessionOptions).toBeUndefined()
  })

  it('keeps the model record but drops an effort overridden by user arguments', () => {
    const plan = buildAgentStartupPlan({
      agent: 'claude',
      prompt: '',
      cmdOverrides: {},
      platform: 'linux',
      allowEmptyPromptLaunch: true,
      sessionOptions: { model: 'opus', effort: 'xhigh' },
      agentArgs: '--effort low'
    })
    expect(plan?.sessionOptions).toEqual({ model: 'opus' })
  })

  it('lets explicit worker preferences override general agent arguments', () => {
    const plan = buildAgentStartupPlan({
      agent: 'codex',
      prompt: '',
      cmdOverrides: {},
      platform: 'linux',
      allowEmptyPromptLaunch: true,
      sessionOptions: { model: 'custom-codex-model', effort: 'high' },
      sessionOptionsOverrideAgentArgs: true,
      agentArgs: '-m gpt-5.5 -c model_reasoning_effort=low'
    })
    expect(plan?.launchCommand).toBe(
      "codex '-m' 'custom-codex-model' '-c' 'model_reasoning_effort=high'"
    )
    expect(plan?.launchConfig.agentCommand).toBe(
      "codex '-m' 'gpt-5.5' '-c' 'model_reasoning_effort=low'"
    )
    expect(plan?.sessionOptions).toEqual({ model: 'custom-codex-model', effort: 'high' })
  })

  it('forwards Antigravity worker model and effort without dropping permission defaults', () => {
    const plan = buildAgentStartupPlan({
      agent: 'antigravity',
      prompt: '',
      cmdOverrides: {},
      platform: 'linux',
      allowEmptyPromptLaunch: true,
      sessionOptions: { model: 'gemini-3.1-pro-high', effort: 'high' },
      sessionOptionsOverrideAgentArgs: true,
      agentArgs: '--dangerously-skip-permissions'
    })
    expect(plan?.launchCommand).toBe(
      "agy '--dangerously-skip-permissions' '--model' 'gemini-3.1-pro-high' '--effort' 'high'"
    )
    expect(plan?.launchConfig.agentCommand).toBe("agy '--dangerously-skip-permissions'")
    expect(plan?.sessionOptions).toEqual({ model: 'gemini-3.1-pro-high', effort: 'high' })
  })

  it('forwards Muse worker model and effort after its workspace-trust default', () => {
    const plan = buildAgentStartupPlan({
      agent: 'muse',
      prompt: '',
      cmdOverrides: {},
      platform: 'linux',
      allowEmptyPromptLaunch: true,
      sessionOptions: { model: 'muse-spark-1.3', effort: 'xhigh' },
      sessionOptionsOverrideAgentArgs: true,
      agentArgs: '--model muse-spark-1.2'
    })
    expect(plan?.launchCommand).toBe(
      "muse --trust-workspace '--model' 'muse-spark-1.3' '--reasoning-effort' 'xhigh'"
    )
    expect(plan?.sessionOptions).toEqual({ model: 'muse-spark-1.3', effort: 'xhigh' })
  })

  it('keeps OpenCode agent arguments while replacing only the per-launch model', () => {
    const plan = buildAgentStartupPlan({
      agent: 'opencode',
      prompt: '',
      cmdOverrides: {},
      platform: 'linux',
      allowEmptyPromptLaunch: true,
      sessionOptions: { model: 'zai-coding-plan/glm-5.3-flash' },
      sessionOptionsOverrideAgentArgs: true,
      agentArgs: '--share --model opencode/global-default'
    })
    expect(plan?.launchCommand).toBe("opencode '--share' '--model' 'zai-coding-plan/glm-5.3-flash'")
    expect(plan?.launchConfig.agentCommand).toBe(
      "opencode '--share' '--model' 'opencode/global-default'"
    )
    expect(plan?.sessionOptions).toEqual({ model: 'zai-coding-plan/glm-5.3-flash' })
  })

  it('inserts worker preferences before an argument terminator', () => {
    const plan = buildAgentStartupPlan({
      agent: 'codex',
      prompt: '',
      cmdOverrides: {},
      platform: 'linux',
      allowEmptyPromptLaunch: true,
      sessionOptions: { model: 'custom-codex-model', effort: 'high' },
      sessionOptionsOverrideAgentArgs: true,
      agentArgs: '--dangerously-bypass-approvals-and-sandbox -- literal'
    })
    expect(plan?.launchCommand).toBe(
      "codex '--dangerously-bypass-approvals-and-sandbox' '-m' 'custom-codex-model' '-c' 'model_reasoning_effort=high' '--' 'literal'"
    )
  })

  it('rejects conflicting singleton flags in an agent command override', () => {
    expect(
      resolveAgentLaunchCommand({
        agent: 'codex',
        cmdOverrides: { codex: 'codex --profile work -m gpt-5.5' },
        platform: 'linux',
        shell: 'posix',
        sessionOptions: { model: 'custom-codex-model', effort: 'high' },
        sessionOptionsOverrideAgentArgs: true
      })
    ).toEqual({
      ok: false,
      error:
        'Agent command override conflicts with the requested launch preferences. Remove model or effort flags from the command override.'
    })
  })

  it('recognizes a long Codex model flag overriding the generated short flag', () => {
    const plan = buildAgentStartupPlan({
      agent: 'codex',
      prompt: '',
      cmdOverrides: {},
      platform: 'linux',
      allowEmptyPromptLaunch: true,
      sessionOptions: { model: 'gpt-5.6-sol', effort: 'medium' },
      agentArgs: '--model gpt-5.5'
    })
    expect(plan?.sessionOptions).toBeUndefined()
  })

  it('keeps one-time picker flags out of the command captured for resume', () => {
    const plan = buildAgentStartupPlan({
      agent: 'codex',
      prompt: '',
      cmdOverrides: {},
      platform: 'linux',
      allowEmptyPromptLaunch: true,
      sessionOptions: { model: 'gpt-5.6-sol', effort: 'medium' },
      agentArgs: '--dangerously-bypass-approvals-and-sandbox'
    })
    expect(plan?.launchConfig.agentCommand).toBe(
      "codex '--dangerously-bypass-approvals-and-sandbox'"
    )
  })

  it('quotes option values for a remote POSIX launch', () => {
    const plan = buildAgentStartupPlan({
      agent: 'claude',
      prompt: '',
      cmdOverrides: {},
      platform: 'linux',
      isRemote: true,
      allowEmptyPromptLaunch: true,
      sessionOptions: { model: "team's-model", effort: 'high' }
    })
    expect(plan?.launchCommand).toContain(`'team'"'"'s-model'`)
  })

  it('threads options through native draft launches', () => {
    const plan = buildAgentDraftLaunchPlan({
      agent: 'claude',
      draft: 'review this',
      cmdOverrides: {},
      platform: 'linux',
      sessionOptions: { model: 'opus', effort: 'high' }
    })
    expect(plan?.launchCommand).toContain("claude '--model' 'opus' '--effort' 'high'")
    expect(plan?.sessionOptions).toEqual({ model: 'opus', effort: 'high' })
  })

  it('lets explicit worker preferences override configured arguments in draft launches', () => {
    const plan = buildAgentDraftLaunchPlan({
      agent: 'claude',
      draft: 'review this',
      cmdOverrides: {},
      platform: 'linux',
      agentArgs: '--model haiku --effort low',
      sessionOptions: { model: 'opus', effort: 'high' },
      sessionOptionsOverrideAgentArgs: true
    })

    expect(plan?.launchCommand).toContain(
      "claude '--model' 'opus' '--effort' 'high' --prefill 'review this'"
    )
    expect(plan?.launchCommand).not.toContain('haiku')
    expect(plan?.launchCommand).not.toContain("'low'")
  })

  it('applies explicit session options to resume commands', () => {
    const plan = buildAgentResumeStartupPlan({
      agent: 'codex',
      providerSession: { key: 'session_id', id: 'thread-1' },
      cmdOverrides: {},
      platform: 'linux',
      agentArgs: '-m gpt-5.6-sol -c model_reasoning_effort=medium',
      sessionOptions: { model: 'gpt-5.5', effort: 'high' },
      sessionOptionsOverrideAgentArgs: true
    })
    expect(plan?.launchCommand).toBe(
      "codex '-m' 'gpt-5.5' '-c' 'model_reasoning_effort=high' 'resume' 'thread-1'"
    )
    expect(plan?.launchConfig.agentCommand).toBe(
      "codex '-m' 'gpt-5.6-sol' '-c' 'model_reasoning_effort=medium'"
    )
    expect(plan?.sessionOptions).toEqual({ model: 'gpt-5.5', effort: 'high' })
  })
})
