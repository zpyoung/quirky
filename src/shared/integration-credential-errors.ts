export type IntegrationCredentialService = 'Linear' | 'Jira'

export function credentialDecryptionMessage(service: IntegrationCredentialService): string {
  return `Could not decrypt saved ${service} credential. Approve Keychain access or reconnect ${service}.`
}

// Why: decrypt errors cross IPC/RPC boundaries where only the message
// survives serialization, so detection matches on the canonical message.
export function isIntegrationCredentialDecryptionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return (
    message.includes(credentialDecryptionMessage('Linear')) ||
    message.includes(credentialDecryptionMessage('Jira'))
  )
}

export const LINEAR_AUTHENTICATION_ERROR = 'Linear authentication expired for this workspace.'

// Why: provider diagnostics can carry request details; callers show only this stable text.
export function linearIssueReadFailureMessage(error: unknown): string {
  return isIntegrationCredentialDecryptionError(error)
    ? credentialDecryptionMessage('Linear')
    : 'Unable to load Linear issues. Try again.'
}
