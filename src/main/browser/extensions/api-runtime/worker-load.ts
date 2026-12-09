import { randomBytes, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile
} from 'node:fs/promises'
import { join, posix } from 'node:path'
import { z } from 'zod'
import { hasDeclarativeNetRequestPermission } from '../declarative-net-request/dnr-access'
import type { DnrExtensionRules } from '../declarative-net-request/extension-rules'
import {
  chromiumUrlPathPattern,
  compileExtensionUrlPattern,
  matchesChromiumPattern,
  type ExtensionUrlMatch
} from './chromium-pattern'
import { browserExtensionWorkerSource } from './worker-bindings'
import { EXTENSION_WORKER_CALL, EXTENSION_WORKER_SCHEME } from './worker-protocol'

import { readExtensionCommands, type ExtensionCommand } from './commands'
import { ExtensionContextMenus } from './context-menus'
import { ExtensionSidePanelState } from './side-panel-api'

const manifestSchema = z.looseObject({
  manifest_version: z.union([z.literal(2), z.literal(3)]),
  background: z
    .looseObject({ service_worker: z.string().optional(), type: z.string().optional() })
    .optional(),
  permissions: z.array(z.string()).optional(),
  optional_permissions: z.array(z.string()).optional(),
  host_permissions: z.array(z.string()).optional(),
  content_security_policy: z.unknown().optional(),
  web_accessible_resources: z.unknown().optional(),
  commands: z.unknown().optional(),
  action: z.looseObject({ default_popup: z.string().optional() }).optional()
})
const resourceSchema = z.array(z.looseObject({ resources: z.array(z.string()) }))

type Manifest = z.infer<typeof manifestSchema>
export type WorkerGrant = {
  path: string
  token: string
  permissions: ReadonlySet<string>
  hosts: readonly ExtensionUrlMatch[]
  scriptPath: string
  shimPath: string
  commands?: ExtensionCommand[]
  action?: { default_popup?: string }
  menus?: ExtensionContextMenus
  installation?: { marker: string; previousVersion?: string; pending?: Promise<void> }
  dnrRules?: Promise<DnrExtensionRules | undefined>
  sidePanel?: ExtensionSidePanelState
}
export type PreparedExtensionLoad = { path: string; temporary: boolean; worker?: WorkerGrant }

function extensionWorkerPath(raw: string): string {
  // Chromium resolves the manifest's worker against the extension origin. Never treat it as an
  // OS path, nor decode an encoded separator into a different filesystem target.
  const origin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop'
  const url = new URL(raw, `${origin}/`)
  const segments = url.pathname
    .slice(1)
    .split('/')
    .map((part) => decodeURIComponent(part))
  if (
    `${url.protocol}//${url.host}` !== origin ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    segments.some((part) => !part || part === '.' || part === '..' || /[/\\\0]/.test(part))
  ) {
    throw new Error('Extension worker is not a package script')
  }
  return segments.join('/')
}

function permitWorkerTransport(policy: string): string {
  const directives = policy.split(';')
  const indexOf = (name: string) =>
    directives.findIndex((entry) => entry.trim().split(/\s+/, 1)[0]?.toLowerCase() === name)
  const connect = indexOf('connect-src')
  const fallback = connect < 0 ? indexOf('default-src') : connect
  if (fallback < 0) {
    return policy
  }
  const sources = directives[fallback]
    .trim()
    .split(/\s+/)
    .slice(1)
    .filter((source) => source !== "'none'")
  const scheme = `${EXTENSION_WORKER_SCHEME}:`
  if (!sources.includes(scheme)) {
    sources.push(scheme)
  }
  const directive = `connect-src ${sources.join(' ')}`
  if (connect < 0) {
    directives.push(directive)
  } else {
    directives[connect] = directive
  }
  return directives.join(';')
}

function moduleSource(shim: string, source: Buffer): Buffer {
  let at = source.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? 3 : 0
  let prefix = ''
  if (source[at] === 0x23 && source[at + 1] === 0x21) {
    while (at < source.length && source[at] !== 0x0a && source[at] !== 0x0d) {
      at++
    }
    prefix = '\n'
  }
  return Buffer.concat([
    source.subarray(0, at),
    Buffer.from(`${prefix}import ${JSON.stringify(shim)};\n`),
    source.subarray(at)
  ])
}

async function listPackageFiles(
  root: string,
  prefix = '',
  paths: string[] = []
): Promise<string[]> {
  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    const path = posix.join(prefix, entry.name)
    if (entry.isDirectory()) {
      await listPackageFiles(root, path, paths)
    } else if (entry.isFile()) {
      paths.push(path)
    }
  }
  return paths
}

async function restrictPublicResources(manifest: Manifest, folder: string): Promise<void> {
  if (manifest.web_accessible_resources === undefined) {
    return
  }
  const entries = resourceSchema.parse(manifest.web_accessible_resources)
  if (!entries.some(({ resources }) => resources.some((resource) => resource.includes('*')))) {
    return
  }
  // Freeze globs to signed package members before writing the secret. In particular a public
  // `resources: ["*"]` must not grant access to files Quirky adds to the load copy.
  const paths = await listPackageFiles(folder)
  let remainingChecks = 2_000_000
  let outputBytes = 0
  manifest.web_accessible_resources = entries.map((entry) => {
    const resources = new Set<string>()
    for (const resource of entry.resources) {
      if (!resource.includes('*')) {
        resources.add(resource)
        continue
      }
      remainingChecks -= paths.length
      if (remainingChecks < 0) {
        throw new Error('Extension has too many web accessible resource patterns')
      }
      const pattern = chromiumUrlPathPattern(resource.replace(/^\/+/, ''))
      for (const path of paths) {
        // A literal asterisk in a filename cannot be emitted without becoming a new wildcard.
        if (!path.includes('*') && matchesChromiumPattern(path, pattern)) {
          resources.add(path)
        }
      }
    }
    for (const path of resources) {
      outputBytes += Buffer.byteLength(path) + 3
      if (outputBytes > 4 * 1024 * 1024) {
        throw new Error('Extension has too many web accessible resources')
      }
    }
    return { ...entry, resources: [...resources] }
  })
}

/** The signed package stays untouched; every Electron load gets a distinct worker and credential. */
export async function prepareExtensionLoad(
  source: string,
  runtimeRoot: string,
  stateFile?: string
): Promise<PreparedExtensionLoad> {
  const manifest = manifestSchema.parse(
    JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8'))
  )
  const serviceWorker =
    manifest.manifest_version === 3 ? manifest.background?.service_worker : undefined
  const blockedOptional = (permission: string) =>
    permission === 'nativeMessaging' || permission === 'notifications'
  if (
    !serviceWorker &&
    !manifest.permissions?.includes('nativeMessaging') &&
    !manifest.optional_permissions?.some(blockedOptional)
  ) {
    return { path: source, temporary: false }
  }
  // A worker grant comes from required permissions only; do not allow optional escalation.
  if (manifest.permissions?.includes('nativeMessaging')) {
    manifest.permissions = manifest.permissions.filter(
      (permission) => permission !== 'nativeMessaging'
    )
  }
  if (manifest.optional_permissions?.some(blockedOptional)) {
    manifest.optional_permissions = manifest.optional_permissions.filter(
      (permission) => !blockedOptional(permission)
    )
  }
  const path = await mkdtemp(join(runtimeRoot, 'load-'))
  try {
    await cp(source, path, {
      recursive: true,
      mode: constants.COPYFILE_FICLONE,
      filter: async (from) => {
        const info = await lstat(from)
        if (!info.isFile() && !info.isDirectory()) {
          throw new Error('Extension package is not a regular file tree')
        }
        return true
      }
    })
    if (!serviceWorker) {
      await writeFile(join(path, 'manifest.json'), JSON.stringify(manifest))
      return { path, temporary: true }
    }
    await restrictPublicResources(manifest, path)
    const scriptPath = extensionWorkerPath(serviceWorker)
    const script = join(path, scriptPath)
    if (!(await lstat(script)).isFile() || scriptPath.toLowerCase() === 'manifest.json') {
      throw new Error('Extension worker is not a package script')
    }
    const privateDirectory = `quirky-extension-${randomUUID()}`
    const privateRoot = join(path, privateDirectory)
    await mkdir(privateRoot, { mode: 0o700 })
    const shim = `/${privateDirectory}/api.js`
    const token = randomBytes(32).toString('hex')
    const permissions = new Set(manifest.permissions)
    const hosts = (manifest.host_permissions ?? []).flatMap((host) => {
      const pattern = compileExtensionUrlPattern(host, 'host')
      return pattern ? [pattern] : []
    })
    const worker: WorkerGrant = {
      path,
      token,
      permissions,
      hosts,
      scriptPath,
      shimPath: shim.slice(1),
      commands: readExtensionCommands(manifest.commands, manifest.action !== undefined),
      action: manifest.action,
      installation: stateFile ? { marker: `${stateFile}.installed` } : undefined,
      ...(permissions.has('sidePanel')
        ? { sidePanel: await ExtensionSidePanelState.load(stateFile && `${stateFile}.panel`) }
        : {}),
      ...(permissions.has('contextMenus')
        ? { menus: await ExtensionContextMenus.open(stateFile) }
        : {})
    }
    await writeFile(
      join(privateRoot, 'api.js'),
      browserExtensionWorkerSource({
        endpoint: EXTENSION_WORKER_CALL,
        token,
        storage: permissions.has('storage'),
        management: permissions.has('management'),
        webNavigation: permissions.has('webNavigation'),
        cookies: permissions.has('cookies'),
        contextMenus: permissions.has('contextMenus'),
        webRequest: permissions.has('webRequest'),
        notifications: permissions.has('notifications'),
        action: manifest.action !== undefined,
        dnr: hasDeclarativeNetRequestPermission(permissions),
        sidePanel: permissions.has('sidePanel')
      }),
      { flag: 'wx', mode: 0o600 }
    )
    if (manifest.background?.type === 'module') {
      await writeFile(script, moduleSource(shim, await readFile(script)))
    } else {
      // A separate script avoids conflicts with the original's global lexical declarations.
      await rename(script, join(privateRoot, 'original.js'))
      await writeFile(
        script,
        `importScripts(${JSON.stringify(shim)}, ${JSON.stringify(`/${privateDirectory}/original.js`)});\n`,
        { flag: 'wx', mode: 0o600 }
      )
    }
    const policy = manifest.content_security_policy
    if (
      typeof policy === 'object' &&
      policy !== null &&
      'extension_pages' in policy &&
      typeof policy.extension_pages === 'string'
    ) {
      manifest.content_security_policy = {
        ...policy,
        extension_pages: permitWorkerTransport(policy.extension_pages)
      }
    }
    await writeFile(join(path, 'manifest.json'), JSON.stringify(manifest))
    return { path, temporary: true, worker }
  } catch (error) {
    await rm(path, { recursive: true, force: true })
    throw error
  }
}
