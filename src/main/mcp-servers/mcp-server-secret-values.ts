import { createHash } from 'node:crypto'
import { getSecretStore, hasSecretStore } from '../../shared/secret-store'
import { McpServersError } from '../../shared/mcp-servers/mcp-servers-error'
import type { StoredMcpServer } from './mcp-host-list-file'

export const secretsUnavailable = (): McpServersError =>
  new McpServersError(
    'mcp_server_secrets_unavailable',
    'This host can’t seal saved values (its keychain is unavailable), so it can’t keep headers, environment values, or keys in a URL or arguments.'
  )

/** Whether this host can seal saved values at rest. */
export async function canSaveMcpSecrets(): Promise<boolean> {
  if (!hasSecretStore()) {
    return false
  }
  try {
    return await getSecretStore().isEncryptionAvailable()
  } catch {
    return false
  }
}

export async function seal(values: Record<string, string>): Promise<Record<string, string>> {
  const entries = Object.entries(values)
  if (entries.length === 0) {
    return {}
  }
  if (!(await canSaveMcpSecrets())) {
    throw secretsUnavailable()
  }
  const store = getSecretStore()
  try {
    const sealed: [string, string][] = []
    for (const [key, value] of entries) {
      sealed.push([key, (await store.encryptString(value)).toString('base64')])
    }
    return Object.fromEntries(sealed)
  } catch {
    throw secretsUnavailable()
  }
}

/** The saved values in the clear; null when any can't be opened on this host. */
export async function unseal(
  secrets: Record<string, string>
): Promise<Record<string, string> | null> {
  const entries = Object.entries(secrets)
  if (entries.length === 0) {
    return {}
  }
  if (!(await canSaveMcpSecrets())) {
    return null
  }
  const store = getSecretStore()
  try {
    const opened: [string, string][] = []
    for (const [key, value] of entries) {
      opened.push([key, await store.decryptString(Buffer.from(value, 'base64'))])
    }
    return Object.fromEntries(opened)
  } catch {
    return null
  }
}

type Target = { url: string } | { args: string[] }

/** The real URL or arguments of an entry whose stored copy is redacted; null when they don't open here. */
export async function openTarget(entry: StoredMcpServer): Promise<Target | null> {
  if (!entry.sealedTarget) {
    return 'url' in entry ? { url: entry.url } : { args: entry.args }
  }
  const opened = (await unseal({ target: entry.sealedTarget }))?.target
  if (opened === undefined) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(opened)
    if (typeof parsed === 'object' && parsed !== null) {
      if ('url' in parsed && typeof parsed.url === 'string') {
        return { url: parsed.url }
      }
      if (
        'args' in parsed &&
        Array.isArray(parsed.args) &&
        parsed.args.every((arg): arg is string => typeof arg === 'string')
      ) {
        return { args: parsed.args }
      }
    }
  } catch {
    // An unreadable sealed target opens to nothing, like a value sealed on another computer.
  }
  return null
}

/** The server's own settings and saved values, never its switches. */
export function versionOf(entry: StoredMcpServer): string {
  const target = 'url' in entry ? ['url', entry.url] : ['command', entry.command, entry.args]
  return createHash('sha256')
    .update(JSON.stringify([entry.name, target, entry.secrets, entry.sealedTarget ?? null]))
    .digest('hex')
}
