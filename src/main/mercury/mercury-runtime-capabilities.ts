// What a ready Mercury owner offers that Quirky may use: the capabilities its `runtime.describe`
// advertises that Quirky knows, each only when the description member its contract defines agrees.

import {
  MERCURY_RUNTIME_CAPABILITIES,
  type MercuryRuntimeCapability
} from '../../shared/mercury-runtime'
import { isRecord } from './mercury-owner-control'

export type MercuryMcpSessionBinding = { version: 1; headers: string[] }

export type MercurySpendBudget = { version: 1; mode: 'off' | 'hard' }

export type MercuryRuntimeFeatures = {
  /** Known capabilities the owner advertised and described consistently, in Quirky's order. */
  capabilities: MercuryRuntimeCapability[]
  mcpSessionBinding: MercuryMcpSessionBinding | null
  spendBudget: MercurySpendBudget | null
  /** Advertised names Quirky doesn't know or whose description contradicts them; never used. */
  ignored: string[]
}

const KNOWN: ReadonlySet<string> = new Set(MERCURY_RUNTIME_CAPABILITIES)

function isKnown(name: string): name is MercuryRuntimeCapability {
  return KNOWN.has(name)
}

/** Reads a `runtime.describe` result. Unknown or self-contradicting capabilities are left out, so
 *  a newer owner never gets Quirky to rely on behaviour it hasn't qualified. */
export function negotiateMercuryRuntime(
  description: Record<string, unknown>
): MercuryRuntimeFeatures {
  const advertised = Array.isArray(description.capabilities)
    ? description.capabilities.filter((name): name is string => typeof name === 'string')
    : []
  const mcpSessionBinding = advertised.includes('mcp-session-binding-v1')
    ? mcpBinding(description.mcp_session_binding)
    : null
  const spendBudget = advertised.includes('quirky-spend-grant-v1')
    ? budget(description.budget)
    : null
  const described = (name: MercuryRuntimeCapability): boolean =>
    (name !== 'mcp-session-binding-v1' || mcpSessionBinding !== null) &&
    (name !== 'quirky-spend-grant-v1' || spendBudget !== null)
  const capabilities = MERCURY_RUNTIME_CAPABILITIES.filter(
    (name) => advertised.includes(name) && described(name)
  )
  const ignored = [...new Set(advertised)].filter((name) => !isKnown(name) || !described(name))
  return { capabilities, mcpSessionBinding, spendBudget, ignored }
}

function mcpBinding(member: unknown): MercuryMcpSessionBinding | null {
  if (
    !isRecord(member) ||
    member.contract !== 'mcp-session-binding-v1' ||
    !Array.isArray(member.versions) ||
    !member.versions.includes(1) ||
    !Array.isArray(member.headers) ||
    member.headers.length === 0
  ) {
    return null
  }
  const headers = member.headers.filter((header): header is string => typeof header === 'string')
  return headers.length === member.headers.length ? { version: 1, headers } : null
}

function budget(member: unknown): MercurySpendBudget | null {
  if (
    !isRecord(member) ||
    member.contract !== 'quirky-spend-grant-v1' ||
    !Array.isArray(member.supported_versions) ||
    !member.supported_versions.includes(1) ||
    (member.mode !== 'off' && member.mode !== 'hard')
  ) {
    return null
  }
  return { version: 1, mode: member.mode }
}
