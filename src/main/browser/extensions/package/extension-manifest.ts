import { mkdir, lstat, opendir, writeFile } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { z } from 'zod'
import type {
  BrowserExtensionPackage,
  BrowserExtensionPermissions
} from '../../../../shared/browser-extensions'
import type { VerifiedCrx } from './crx3'
import { indexExtensionZip, readSmallZipMember, readZipMember } from './extension-zip'

const MAX_METADATA_BYTES = 1024 * 1024
const MAX_NAME_LENGTH = 4096
const MANIFEST_NAME = 'manifest.json'
const UTF8 = new TextDecoder('utf-8', { fatal: true })
const manifestMetadata = z.looseObject({
  name: z
    .string()
    .max(MAX_NAME_LENGTH)
    .refine((name) => name.trim().length > 0),
  version: z.string().refine(validVersion),
  manifest_version: z.union([z.literal(2), z.literal(3)]),
  key: z.string().optional()
})
const localeMessage = z.object({
  message: z
    .string()
    .max(MAX_NAME_LENGTH)
    .refine((message) => message.trim().length > 0),
  placeholders: z.record(z.string(), z.object({ content: z.string() })).optional()
})

type PermissionSummary = { permissions: string[]; hostPermissions: string[] }
export type WebStoreExtensionMetadata = { name: string; version: string } & PermissionSummary & {
    optionalPermissions: string[]
    optionalHostPermissions: string[]
  }

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : []
}

function collectPermissionTargets(value: unknown, api: Set<string>, hosts: Set<string>): void {
  for (const permission of strings(value)) {
    const target = permission === '<all_urls>' || permission.includes('://') ? hosts : api
    target.add(permission)
  }
}

/** Declared current access, possible future grants, and who can message the extension. */
export function summarizeManifestPermissions(manifest: unknown): BrowserExtensionPermissions {
  const permissions = new Set<string>()
  const hosts = new Set<string>()
  const optionalPermissions = new Set<string>()
  const optionalHosts = new Set<string>()
  let externallyConnectable: BrowserExtensionPermissions['externallyConnectable']
  if (typeof manifest === 'object' && manifest !== null && !Array.isArray(manifest)) {
    collectPermissionTargets(
      'permissions' in manifest ? manifest.permissions : undefined,
      permissions,
      hosts
    )
    collectPermissionTargets(
      'optional_permissions' in manifest ? manifest.optional_permissions : undefined,
      optionalPermissions,
      optionalHosts
    )
    for (const host of strings(
      'host_permissions' in manifest ? manifest.host_permissions : undefined
    )) {
      hosts.add(host)
    }
    for (const host of strings(
      'optional_host_permissions' in manifest ? manifest.optional_host_permissions : undefined
    )) {
      optionalHosts.add(host)
    }
    const external = 'externally_connectable' in manifest ? manifest.externally_connectable : null
    if (external && typeof external === 'object' && !Array.isArray(external)) {
      externallyConnectable = {
        sites: [...new Set(strings('matches' in external ? external.matches : undefined))].sort(),
        extensionIds: [...new Set(strings('ids' in external ? external.ids : undefined))].sort()
      }
    }
    if ('content_scripts' in manifest && Array.isArray(manifest.content_scripts)) {
      for (const script of manifest.content_scripts) {
        if (typeof script === 'object' && script !== null && 'matches' in script) {
          for (const host of strings(script.matches)) {
            hosts.add(host)
          }
        }
      }
    }
  }
  return {
    permissions: [...permissions].sort(),
    hostPermissions: [...hosts].sort(),
    ...(optionalPermissions.size ? { optionalPermissions: [...optionalPermissions].sort() } : {}),
    ...(optionalHosts.size ? { optionalHostPermissions: [...optionalHosts].sort() } : {}),
    ...(externallyConnectable ? { externallyConnectable } : {})
  }
}

function parseJson(bytes: Buffer): unknown {
  return JSON.parse(UTF8.decode(bytes))
}

function validVersion(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 23 || /[^0-9.]/.test(value)) {
    return false
  }
  const parts = value.split('.')
  return (
    parts.length <= 4 &&
    parts.some((part) => part !== '0') &&
    parts.every((part) => /^(0|[1-9][0-9]{0,4})$/.test(part) && Number(part) <= 65535)
  )
}

function parseManifest(bytes: Buffer, publicKey: Buffer) {
  const parsed = manifestMetadata.safeParse(parseJson(bytes))
  if (!parsed.success) {
    throw new Error('Extension package has invalid manifest metadata')
  }
  const manifest = parsed.data
  const key = publicKey.toString('base64')
  if (manifest.key !== undefined) {
    const declared = manifest.key
      .replace(/^\s*-----BEGIN PUBLIC KEY-----|-----END PUBLIC KEY-----\s*$/g, '')
      .replace(/\s/g, '')
    if (declared !== key && declared !== key.replace(/=+$/, '')) {
      throw new Error('Extension manifest key does not match its signed identity')
    }
  }
  const { name, version } = manifest
  // Chromium derives the unpacked ID from this key instead of the staging directory.
  manifest.key = key
  return { manifest, name, version }
}

function localizedName(messages: unknown, key: string, fallback: string): string {
  if (typeof messages !== 'object' || messages === null || Array.isArray(messages)) {
    return fallback
  }
  const entry = Object.entries(messages).find(([name]) => name.toLowerCase() === key)?.[1]
  const parsed = localeMessage.safeParse(entry)
  if (!parsed.success) {
    return fallback
  }
  const { message: template, placeholders = {} } = parsed.data
  const contents = new Map(
    Object.entries(placeholders).map(([name, { content }]) => [name.toLowerCase(), content])
  )
  let remaining = MAX_NAME_LENGTH - template.length
  let oversized = false
  const message = template.replace(/\$([\w@]+)\$/g, (token, name: string) => {
    const content = contents.get(name.toLowerCase())
    if (content === undefined) {
      return token
    }
    const extra = Math.max(0, content.length - token.length)
    if (extra > remaining) {
      oversized = true
      return token
    }
    remaining -= extra
    return content
  })
  return oversized ? fallback : message
}

async function requireEmptyPrivateDirectory(destination: string): Promise<void> {
  const stat = await lstat(destination)
  if (!stat.isDirectory() || (stat.mode & 0o077) !== 0) {
    throw new Error('Extension destination must be a private directory')
  }
  const directory = await opendir(destination)
  try {
    if (await directory.read()) {
      throw new Error('Extension destination must be empty')
    }
  } finally {
    await directory.close()
  }
}

/** The caller owns the private staging folder and removes it if preparation fails. */
export async function materializeVerifiedExtension(
  verified: VerifiedCrx,
  destination: string,
  signal?: AbortSignal
): Promise<WebStoreExtensionMetadata> {
  signal?.throwIfAborted()
  await requireEmptyPrivateDirectory(destination)
  const { directories, files, directoryEntries } = indexExtensionZip(verified.archive)
  const manifestFile = files.get(MANIFEST_NAME)
  if (!manifestFile) {
    throw new Error('Extension package has no root manifest.json')
  }
  const { manifest, name, version } = parseManifest(
    await readSmallZipMember(manifestFile, MAX_METADATA_BYTES, signal),
    verified.publicKey
  )
  const required = summarizeManifestPermissions(manifest)
  const optional = summarizeManifestPermissions({
    permissions: manifest.optional_permissions,
    host_permissions: manifest.optional_host_permissions
  })
  if (
    required.permissions.includes('nativeMessaging') ||
    optional.permissions.includes('nativeMessaging')
  ) {
    throw new Error('Native messaging is not supported for browser extensions')
  }
  files.delete(MANIFEST_NAME)
  const messageKey = /^__MSG_(\w+)__$/.exec(name)?.[1]?.toLowerCase()
  const locale = manifest.default_locale
  const messagesFile =
    messageKey && typeof locale === 'string' && /^[\w@-]+$/.test(locale)
      ? files.get(`_locales/${locale}/messages.json`)
      : undefined
  let displayName = name
  let messagesBytes: Buffer | undefined
  if (messagesFile && messageKey && messagesFile.size <= MAX_METADATA_BYTES) {
    messagesBytes = await readSmallZipMember(messagesFile, MAX_METADATA_BYTES, signal)
    let messages: unknown
    try {
      messages = parseJson(messagesBytes)
    } catch {
      // Missing or invalid localization does not affect the manifest's identity or permissions.
    }
    displayName = localizedName(messages, messageKey, name)
    files.delete(messagesFile.path)
  }

  for (const entry of directoryEntries) {
    for await (const _chunk of readZipMember(entry, signal)) {
      throw new Error('Extension ZIP directory has file data')
    }
  }
  for (const path of directories) {
    signal?.throwIfAborted()
    await mkdir(join(destination, path), { mode: 0o700 })
  }
  for (const file of files.values()) {
    signal?.throwIfAborted()
    await pipeline(
      readZipMember(file, signal),
      createWriteStream(join(destination, file.path), { flags: 'wx', mode: 0o600 }),
      { signal }
    )
  }
  if (messagesBytes && messagesFile) {
    await writeFile(join(destination, messagesFile.path), messagesBytes, {
      flag: 'wx',
      mode: 0o600,
      signal
    })
  }
  signal?.throwIfAborted()
  await writeFile(join(destination, MANIFEST_NAME), JSON.stringify(manifest), {
    flag: 'wx',
    mode: 0o600,
    signal
  })
  signal?.throwIfAborted()
  return {
    name: displayName,
    version,
    ...required,
    optionalPermissions: optional.permissions,
    optionalHostPermissions: optional.hostPermissions
  }
}
