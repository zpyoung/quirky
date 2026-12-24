/** The AskUserQuestion suppression flag/value pairs Quirky injects into a managed
 *  Claude Code launch. Lives in `shared` (not the main-process gate module that
 *  owns the version-floor decision) so launch-command composition code running
 *  in the renderer can match against these same literals without pulling
 *  main-process code into the renderer bundle. */
export const CLAUDE_ASK_SUPPRESSION_DISALLOWED_TOOLS_FLAG = '--disallowedTools'
export const CLAUDE_ASK_SUPPRESSION_DISALLOWED_TOOLS_VALUE = 'AskUserQuestion'
export const CLAUDE_ASK_SUPPRESSION_SYSTEM_PROMPT_FLAG = '--append-system-prompt'
export const CLAUDE_ASK_SUPPRESSION_SYSTEM_PROMPT_VALUE =
  'Use the quirky ask CLI (see the quirky-ask skill) only for a real decision or missing input that needs the user before work can continue. Report completion, status, and what to try in your normal response. Never turn a report into an acknowledgment or optional-feedback question such as "Got it", "It works", or "I will check later".'
