import { describe, expect, it } from 'vitest'
import { applyAgentLaunchPermissionArgs } from './agent-launch-picker-permissions'
import { resolveAgentStartupPlanInputs } from './agent-startup-plan-inputs'
import { resolveAgentSessionOptionLaunch } from './agent-session-option-launch'
import { tokenizeStartupCommand } from './tui-agent-startup-shell'
import { buildAgentStartupPlan } from './tui-agent-startup'

const local = { agent: 'codex', platform: 'darwin', isRemote: false, shell: 'posix' } as const
const settings = {
  agentLaunchDefaults: { codex: { model: 'gpt-5.6-sol', optionValues: { effort: 'high' } } }
}

describe('picker launches', () => {
  it('uses a configured default locally without adding default effort to a different model', () => {
    expect(resolveAgentStartupPlanInputs({ ...local, settings })).toMatchObject({
      sessionOptions: { model: 'gpt-5.6-sol', effort: 'high' },
      includeSessionOptionCatalogDefaults: false
    })
    expect(
      resolveAgentStartupPlanInputs({ ...local, settings, sessionOptions: { model: 'gpt-5.5' } })
        .sessionOptions
    ).toEqual({ model: 'gpt-5.5' })
    expect(
      resolveAgentStartupPlanInputs({ ...local, settings, isRemote: true }).sessionOptions
    ).toBeUndefined()
  })

  it('passes a retired model and an explicit effort verbatim', () => {
    expect(
      resolveAgentSessionOptionLaunch('codex', { model: 'gpt-retired', effort: 'high' }, [], false)
        .args
    ).toEqual(['-m', 'gpt-retired', '-c', 'model_reasoning_effort=high'])
  })

  it('passes a Pi provider-qualified model and only the selected effort', () => {
    expect(
      resolveAgentSessionOptionLaunch(
        'pi',
        { model: 'openai/gpt-5.5', effort: 'medium' },
        [],
        false
      ).args
    ).toEqual(['--model', 'openai/gpt-5.5', '--thinking', 'medium'])
  })

  it('removes inherited permission bypass without swallowing arguments or touching text after --', () => {
    const args = applyAgentLaunchPermissionArgs(
      'claude',
      'ask',
      '--dangerously-skip-permissions --permission-mode=bypassPermissions --add-dir "/tmp/my repo" -- "--dangerously-skip-permissions"'
    )
    expect(tokenizeStartupCommand(args, 'posix')).toMatchObject({
      ok: true,
      tokens: [
        '--permission-mode',
        'default',
        '--add-dir',
        '/tmp/my repo',
        '--',
        '--dangerously-skip-permissions'
      ]
    })
    const codexArgs = applyAgentLaunchPermissionArgs(
      'codex',
      'ask',
      '--dangerously-bypass-approvals-and-sandbox -c approval_policy=never -c unrelated=true'
    )
    expect(tokenizeStartupCommand(codexArgs, 'posix')).toMatchObject({
      ok: true,
      tokens: [
        '--ask-for-approval',
        'on-request',
        '--sandbox',
        'workspace-write',
        '-c',
        'unrelated=true'
      ]
    })
  })

  it('keeps CLI arguments authoritative over a Fast setting they already own', () => {
    const picks = { model: 'opus', fastMode: true }
    expect(resolveAgentSessionOptionLaunch('claude', picks, [], false).args).toEqual([
      '--model',
      'opus',
      '--settings',
      '{"fastMode":true}'
    ])
    expect(
      resolveAgentSessionOptionLaunch('claude', picks, ['--settings', './custom.json'], false).args
    ).toEqual(['--model', 'opus'])
  })
  it('overrides effort without discarding a configured model', () => {
    const plan = buildAgentStartupPlan({
      ...resolveAgentStartupPlanInputs({
        agent: 'codex',
        settings: {
          agentDefaultArgs: { codex: '--model gpt-5 -c model_reasoning_effort=low' }
        },
        platform: 'darwin',
        isRemote: false,
        shell: undefined,
        sessionOptions: { effort: 'high' }
      }),
      prompt: '',
      allowEmptyPromptLaunch: true
    })
    expect(plan?.launchCommand).toBe("codex '--model' 'gpt-5' '-c' 'model_reasoning_effort=high'")
  })

  it('keeps a custom Claude settings file when Fast is picked', () => {
    const plan = buildAgentStartupPlan({
      ...resolveAgentStartupPlanInputs({
        agent: 'claude',
        settings: { agentDefaultArgs: { claude: '--settings hooks.json' } },
        platform: 'darwin',
        isRemote: false,
        shell: undefined,
        sessionOptions: { model: 'opus', fastMode: true }
      }),
      prompt: '',
      allowEmptyPromptLaunch: true
    })
    expect(plan?.launchCommand).toBe("claude '--settings' 'hooks.json' '--model' 'opus'")
    expect(plan?.sessionOptions).not.toHaveProperty('fastMode')
  })
})
