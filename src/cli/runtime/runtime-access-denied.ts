import { RuntimeClientError } from './types'
import { isProcessRunning } from './runtime-pid-liveness'

// Why: the errno decides the classification; CODEX_SANDBOX only picks the wording.
export function runtimeAccessDeniedError(
  error: Error,
  pidOrMetadataPath?: number | string
): RuntimeClientError | null {
  const systemCode = 'code' in error ? error.code : undefined
  if (systemCode !== 'EPERM' && systemCode !== 'EACCES') {
    return null
  }
  // Why: a sandbox still sees ESRCH, so a dead Quirky's leftover socket gets not-running advice.
  if (typeof pidOrMetadataPath === 'number' && !isProcessRunning(pidOrMetadataPath)) {
    return null
  }
  const metadataPath = typeof pidOrMetadataPath === 'string' ? pidOrMetadataPath : undefined
  const codexSandbox = Boolean(process.env.CODEX_SANDBOX)
  const [blocked, target] = metadataPath
    ? [`reading Quirky runtime metadata at ${metadataPath}`, 'read']
    : ['connecting to Quirky', 'connection']
  const message = codexSandbox
    ? `The Codex sandbox blocked this command from ${blocked} (${systemCode}). Quirky may be running normally.`
    : `Permission denied ${blocked} (${systemCode}). Quirky may be running normally; this command's sandbox or OS permissions block the ${target}.`
  const retryStep = codexSandbox
    ? 'Re-run this command with escalated permissions, outside the Codex sandbox.'
    : 'Re-run this command outside its sandbox, or as a user allowed to reach the Quirky runtime.'
  return new RuntimeClientError('runtime_access_denied', message, {
    systemCode,
    nextSteps: [
      retryStep,
      "Do not restart Quirky or run 'quirky open'; a restart cannot grant this command access."
    ]
  })
}
