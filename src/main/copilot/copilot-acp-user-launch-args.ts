import { join } from 'node:path'

// Explicit allowlist of `copilot --acp`-safe user flags. Permission-widening flags (--yolo,
// --allow-all*, --allow-tool/url, --assisted-approval, --trust-folder, --mcp-github-auth),
// Quirky-owned session/model/mode/instruction flags, and TUI-only flags are intentionally excluded.
const ALLOWED_VALUE_FLAGS = new Map<string, { option: string; expandHome?: true }>([
  ['add-dir', { option: '--add-dir', expandHome: true }],
  ['add-github-mcp-tool', { option: '--add-github-mcp-tool' }],
  ['add-github-mcp-toolset', { option: '--add-github-mcp-toolset' }],
  ['additional-mcp-config', { option: '--additional-mcp-config' }],
  ['agent', { option: '--agent' }],
  ['auto-tier', { option: '--auto-tier' }],
  ['context', { option: '--context' }],
  ['disable-mcp-server', { option: '--disable-mcp-server' }],
  ['enable-mcp-server', { option: '--enable-mcp-server' }],
  ['log-dir', { option: '--log-dir', expandHome: true }],
  ['log-level', { option: '--log-level' }],
  ['max-ai-credits', { option: '--max-ai-credits' }],
  ['max-autopilot-continues', { option: '--max-autopilot-continues' }],
  ['plugin-dir', { option: '--plugin-dir', expandHome: true }]
])

// Restrictive variadic options only; never bypass Quirky's chat approval picker.
const ALLOWED_VARIADIC_VALUE_FLAGS = new Map<string, string>([
  ['available-tools', '--available-tools'],
  ['deny-tool', '--deny-tool'],
  ['deny-url', '--deny-url'],
  ['excluded-tools', '--excluded-tools'],
  ['secret-env-vars', '--secret-env-vars']
])

const ALLOWED_BOOLEAN_FLAGS = new Map<string, string>([
  ['disable-builtin-mcps', '--disable-builtin-mcps'],
  ['disable-client-telemetry', '--disable-client-telemetry'],
  ['disallow-temp-dir', '--disallow-temp-dir'],
  ['enable-all-github-mcp-tools', '--enable-all-github-mcp-tools'],
  ['experimental', '--experimental'],
  ['no-ask-user', '--no-ask-user'],
  ['no-auto-update', '--no-auto-update'],
  ['no-experimental', '--no-experimental'],
  ['sandbox', '--sandbox']
])

// Dropped flags that always consume the following token, so their value is never parsed as a flag.
const DROPPED_REQUIRED_VALUE_FLAGS = new Set([
  '-C',
  '-i',
  '--interactive',
  '-n',
  '--name',
  '-p',
  '--prompt',
  '--attachment',
  '--choice',
  '--decision',
  '--dynamic-retrieval',
  '--extension-preload',
  '--extension-sdk-path',
  '--mcp-github-auth',
  '--mode',
  '--model',
  '--output-format',
  '--reasoning-effort',
  '--session-id',
  '--stream',
  '--usage-output-file'
])

function expandHomePath(value: string, homePath?: string): string {
  if (!homePath) {
    return value
  }
  if (value === '~') {
    return homePath
  }
  if (value.startsWith('~/')) {
    return join(homePath, value.slice(2))
  }
  return value
}

/** Extracts safe `copilot --acp`-compatible flags from saved Arguments while dropping permission-widening, Quirky-owned, TUI-only, and unknown flags. */
export function resolveCopilotUserLaunchArgs(
  tokens: readonly string[],
  homePath?: string,
): string[] {
  const forwarded: string[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '--') {
      break
    }
    if (!token || !token.startsWith('-') || token === '-') {
      continue
    }
    const separator = token.indexOf('=')
    const rawOption = separator === -1 ? token : token.slice(0, separator)
    if (DROPPED_REQUIRED_VALUE_FLAGS.has(rawOption)) {
      if (separator === -1 && index + 1 < tokens.length) {
        index += 1
      }
      continue
    }
    if (!rawOption.startsWith('--')) {
      continue
    }
    const flag = rawOption.slice(2)
    if (!flag) {
      continue
    }
    const allowedBoolean = ALLOWED_BOOLEAN_FLAGS.get(flag)
    if (allowedBoolean) {
      if (separator !== -1) {
        throw new Error(`Copilot ${allowedBoolean} does not take a value`)
      }
      forwarded.push(allowedBoolean)
      continue
    }
    const allowedValue = ALLOWED_VALUE_FLAGS.get(flag)
    if (allowedValue) {
      const next = tokens[index + 1]
      const rawValue =
        separator === -1
          ? next && !next.startsWith('-')
            ? tokens[++index]
            : ''
          : token.slice(separator + 1)
      if (!rawValue.trim() || rawValue.startsWith('-')) {
        throw new Error(`Copilot ${allowedValue.option} requires a value that is not a flag`)
      }
      const value = allowedValue.expandHome
        ? expandHomePath(rawValue, homePath)
        : rawValue
      forwarded.push(allowedValue.option, value)
      continue
    }
    const allowedVariadic = ALLOWED_VARIADIC_VALUE_FLAGS.get(flag)
    if (allowedVariadic) {
      if (separator !== -1) {
        const value = token.slice(separator + 1)
        if (!value.trim() || value.startsWith('-')) {
          throw new Error(`Copilot ${allowedVariadic} requires a value that is not a flag`)
        }
        forwarded.push(allowedVariadic, value)
        continue
      }
      const values: string[] = []
      while (tokens[index + 1] !== undefined && !tokens[index + 1]!.startsWith('-')) {
        values.push(tokens[++index]!)
      }
      if (values.length === 0 || values.some((value) => !value.trim())) {
        throw new Error(`Copilot ${allowedVariadic} requires a value`)
      }
      forwarded.push(allowedVariadic, ...values)
      continue
    }
    // Anything else (permission-widening, Quirky-owned, TUI-only, or unknown) is dropped.
  }
  return forwarded
}
