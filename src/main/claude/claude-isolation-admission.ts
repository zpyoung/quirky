// Whether Claude can start without the person's own settings here. Read before a chat is made, and
// again at each of its starts.

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { isPathInsideOrEqual } from '../../shared/cross-platform-path'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'

const OWN_SIGN_IN = "Claude signs in through your own settings here, so Quirky can't isolate it."
const CLOUD_SIGN_IN =
  "Claude signs in through a cloud provider's keys here, so Quirky can't isolate it."
const PROJECT_WIDENS =
  "The project's own Claude settings change the sandbox, or open folders or websites outside it, so Quirky can't isolate Claude here."
const HOLDS_HOME = "This folder holds your home folder, so Quirky can't isolate an agent in it."

const SIGN_IN_COMMANDS = [
  'apiKeyHelper',
  'awsAuthRefresh',
  'awsCredentialExport',
  'gcpAuthRefresh',
  'proxyAuthHelper'
]
const CLOUD_SIGN_IN_VARIABLE = /^(CLAUDE_CODE_USE_\w+|AWS_BEARER_TOKEN_BEDROCK)$/
const SIGN_IN_VARIABLE =
  /^(ANTHROPIC_(API_KEY|AUTH_TOKEN|BASE_URL|CUSTOM_HEADERS|UNIX_SOCKET)|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CODE_USE_\w+|AWS_BEARER_TOKEN_BEDROCK)$/
/** `//` and `~` start a path outside the project; so does a `..`. The sandbox opens the network to
 *  the website of a `WebFetch` rule, also with that tool taken out. */
const RULE_OUTSIDE_PROJECT =
  /^(WebFetch\(|(Read|Edit|Write|MultiEdit|NotebookEdit)\((\/\/|~|.*\.\.))/

const claudeSettings = z.looseObject({
  env: z.record(z.string(), z.unknown()).optional(),
  permissions: z
    .looseObject({
      allow: z.array(z.string()).optional(),
      additionalDirectories: z.array(z.unknown()).optional()
    })
    .optional(),
  enabledPlugins: z.record(z.string(), z.unknown()).optional()
})
type ClaudeSettings = z.infer<typeof claudeSettings>

export type ClaudeIsolationAdmission =
  | { isAdmitted: true; projectPlugins: string[] }
  | { isAdmitted: false; reason: string }

async function readSettings(path: string): Promise<ClaudeSettings | null> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return {}
    }
    return null
  }
  try {
    return claudeSettings.safeParse(JSON.parse(text)).data ?? null
  } catch {
    return null
  }
}

function signsIn(settings: ClaudeSettings): boolean {
  return (
    SIGN_IN_COMMANDS.some((key) => settings[key] !== undefined) ||
    Object.keys(settings.env ?? {}).some((name) => SIGN_IN_VARIABLE.test(name))
  )
}

export async function admitClaudeIsolation(input: {
  claudeConfigDir: string
  /** Absent when no workspace is chosen yet, so only the person's side is read. */
  workspace?: string
  /** False for a chat that only reads: Claude then reads none of the project's settings. */
  readsProjectSettings: boolean
  env?: Readonly<Record<string, string>>
}): Promise<ClaudeIsolationAdmission> {
  const refuse = (reason: string) => ({ isAdmitted: false as const, reason })
  if (
    Object.entries(input.env ?? {}).some(
      ([name, value]) => value && CLOUD_SIGN_IN_VARIABLE.test(name)
    )
  ) {
    return refuse(CLOUD_SIGN_IN)
  }
  if (input.workspace && isPathInsideOrEqual(input.workspace, homedir())) {
    return refuse(HOLDS_HOME)
  }
  const projectFolder =
    input.readsProjectSettings && input.workspace && join(input.workspace, '.claude')
  const personal = [
    join(input.claudeConfigDir, 'settings.json'),
    ...(projectFolder ? [join(projectFolder, 'settings.local.json')] : [])
  ]
  for (const path of personal) {
    const settings = await readSettings(path)
    if (!settings) {
      return refuse(`Quirky can't read ${path}, so it can't tell how Claude signs in.`)
    }
    if (signsIn(settings)) {
      return refuse(OWN_SIGN_IN)
    }
  }
  if (!projectFolder) {
    return { isAdmitted: true, projectPlugins: [] }
  }
  const path = join(projectFolder, 'settings.json')
  const project = await readSettings(path)
  if (!project) {
    return refuse(`Quirky can't read ${path}, so it can't isolate Claude here.`)
  }
  const { permissions, enabledPlugins } = project
  return project.sandbox !== undefined ||
    permissions?.additionalDirectories?.length ||
    permissions?.allow?.some((rule) => RULE_OUTSIDE_PROJECT.test(rule))
    ? refuse(PROJECT_WIDENS)
    : { isAdmitted: true, projectPlugins: Object.keys(enabledPlugins ?? {}) }
}
