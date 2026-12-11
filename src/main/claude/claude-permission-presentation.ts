import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk'
import type { AgentJournalApprovalSubject } from '../../shared/agent-session-journal-types'
import {
  stripAnsiEscapeSequences,
  TERMINAL_CONTROL_CHARACTER_PATTERN
} from '../../shared/ansi-escape-sequences'
import { redactString } from '../observability/redactor'
import { replaceDispatchCapabilities } from '../runtime/orchestration/worker-terminal-redaction'
import type { ClaudePromptPresentation } from './claude-prompt-registry'

type ClaudePermissionOptions = Parameters<CanUseTool>[2]

function presentationText(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const sanitized = stripAnsiEscapeSequences(value)
    .replace(TERMINAL_CONTROL_CHARACTER_PATTERN, '')
    .trim()
  return sanitized.length > 0 ? sanitized : null
}

export function claudePermissionPresentation(
  options: ClaudePermissionOptions
): ClaudePromptPresentation {
  const title = presentationText(options.title)
  const displayName = presentationText(options.displayName)
  const description = presentationText(options.description)
  const decisionReason = presentationText(options.decisionReason)
  const blockedPath = presentationText(options.blockedPath)
  const matchedSource = presentationText(options.matchedAskRule?.source)
  const matchedToolName = presentationText(options.matchedAskRule?.toolName)
  const matchedRuleContent = presentationText(options.matchedAskRule?.ruleContent)
  return {
    ...(title ? { title } : {}),
    ...(displayName ? { displayName } : {}),
    ...(description ? { description } : {}),
    ...(decisionReason ? { decisionReason } : {}),
    ...(blockedPath ? { blockedPath } : {}),
    ...(matchedSource && matchedToolName
      ? {
          matchedAskRule: {
            source: matchedSource,
            toolName: matchedToolName,
            ...(matchedRuleContent ? { ruleContent: matchedRuleContent } : {})
          }
        }
      : {})
  }
}

export function claudePermissionSubject(
  toolName: string,
  input: Record<string, unknown>
): AgentJournalApprovalSubject | undefined {
  if (toolName !== 'ExitPlanMode') {
    return undefined
  }
  const text = presentationText(input.plan)
  if (!text) {
    return undefined
  }
  const filePath = presentationText(input.planFilePath) ?? presentationText(input.plan_file_path)
  return {
    kind: 'plan',
    text,
    ...(filePath ? { filePath } : {})
  }
}

const MAX_SHELL_PREVIEW = 1_000
const SHELL_INPUT_FIELDS: Record<string, true> = {
  command: true,
  description: true,
  timeout: true,
  run_in_background: true,
  dangerouslyDisableSandbox: true
}
const SENSITIVE_SHELL_TEXT =
  /\b(?:[-\w]*(?:password|passwd|secret|token|credential|api[-_]?key|private[-_]?key)|authorization|cookie|bearer|dcap_[\w-]*)\b|(?:^|\s)[\w-]+=|:\/\/[^/\s]*@/i

export function claudeShellApprovalPreview(input: Record<string, unknown>): string | null {
  const command = input.command
  if (
    typeof command !== 'string' ||
    command.length > MAX_SHELL_PREVIEW ||
    !command.trim() ||
    /[^ -~]/.test(command) ||
    Object.keys(input).some((key) => !Object.hasOwn(SHELL_INPUT_FIELDS, key)) ||
    (input.run_in_background !== undefined && input.run_in_background !== false) ||
    (input.dangerouslyDisableSandbox !== undefined && input.dangerouslyDisableSandbox !== false) ||
    SENSITIVE_SHELL_TEXT.test(command) ||
    replaceDispatchCapabilities(command).redacted ||
    redactString(command) !== command
  ) {
    return null
  }
  return command
}
