import {
  buildDictationCleanupPrompt,
  sanitizeDictationCleanupOutput,
  toolFreeDictationCleanupAgent,
  type DictationCleanupFailureCodes
} from '../../../shared/speech/dictation/dictation-cleanup'
import type { DictationTerm } from '../../../shared/speech/dictation/dictation-dictionary'
import { planCommitMessageGeneration } from '../../../shared/commit-message-plan'
import { renderSourceControlActionCommandTemplate } from '../../../shared/source-control-ai-actions'
import type { ResolvedSourceControlAiGenerationParams } from '../../../shared/source-control-ai'
import type { VoiceSettings } from '../../../shared/speech/speech-types'
import { runLocalPlanForAgent } from '../source-control-local-generation'
import { spawnSourceControlAgent } from '../source-control-agent-launch'
import type { LocalGenerationTarget } from '../source-control-text-generation-types'

export type GenerateDictationCleanupResult =
  | { success: true; text: string; agentLabel?: string }
  | ({ success: false; canceled?: boolean; error: string } & DictationCleanupFailureCodes)

export async function generateDictationCleanup(input: {
  text: string
  voice: VoiceSettings | undefined
  terms: readonly DictationTerm[]
  params: ResolvedSourceControlAiGenerationParams
  target: LocalGenerationTarget
}): Promise<GenerateDictationCleanupResult> {
  const agent = toolFreeDictationCleanupAgent(input.params)
  if (!agent) {
    return {
      success: false,
      error: 'Choose an agent that can run cleanup without tools.',
      errorCode: 'invalid_config'
    }
  }
  const basePrompt = buildDictationCleanupPrompt(input)
  const prompt = renderSourceControlActionCommandTemplate(
    input.params.commandInputTemplate ?? '{basePrompt}',
    { basePrompt }
  )
  const planned = planCommitMessageGeneration(input.params, prompt)
  if (!planned.ok) {
    return { success: false, error: planned.error, errorCode: 'invalid_config' }
  }
  const { plan } = planned
  if (agent === 'claude') {
    // The ordinary background runner can retry without strict MCP; cleanup must fail closed.
    plan.args.push(
      '--tools',
      '',
      '--mcp-config',
      '{"mcpServers":{}}',
      '--setting-sources',
      '',
      '--disable-slash-commands',
      '--no-session-persistence'
    )
  } else if (agent === 'pi') {
    plan.args.push('--no-extensions', '--no-prompt-templates')
  }
  const result = await runLocalPlanForAgent({
    agentId: agent,
    plan,
    target: input.target,
    emptyResultName: 'cleaned text',
    operation: 'dictation-cleanup',
    spawnAgent: spawnSourceControlAgent
  })
  if (!result.success) {
    return {
      success: false,
      error: `${plan.label} could not run cleanup.`,
      canceled: result.canceled,
      errorCode: 'agent_failed',
      errorParams: { agent: plan.label }
    }
  }
  const text = sanitizeDictationCleanupOutput(result.rawOutput)
  return text
    ? { success: true, text, agentLabel: result.agentLabel }
    : {
        success: false,
        error: `${plan.label} did not return cleaned text.`,
        errorCode: 'empty_output',
        errorParams: { agent: plan.label }
      }
}
