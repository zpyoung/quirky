import { readFileSync, statSync } from 'node:fs'
import { win32 } from 'node:path'

export type ParsedWindowsCmdShim =
  | { kind: 'node'; script: string; nodePathPrefix?: string }
  | { kind: 'direct'; target: string }

export type WindowsCmdShimResolution = {
  program: string
  prefixArgs: readonly string[]
  env?: NodeJS.ProcessEnv
}

const relativePrefix = String.raw`"(?:%~dp0|%dp0%)\\?`
const shimPath = `${relativePrefix}([^"\\r\\n]+)"`
const localNode = `${relativePrefix}node\\.exe"`
const forwardArgs = ' +%\\*'
const direct = new RegExp(`^${shimPath}${forwardArgs}$`, 'i')
const npmRun = new RegExp(
  `^endLocal & goto #_undefined_# 2>NUL \\|\\| title %COMSPEC% & "%_prog%" +${shimPath}${
    forwardArgs
  }$`,
  'i'
)
const selectNode = new RegExp(`^@?IF EXIST ${localNode} \\($`, 'i')
const saveLocalNode = new RegExp(`^SET "_prog=${localNode.slice(1)}$`, 'i')
const runLocalNode = new RegExp(`^${localNode} +${shimPath}${forwardArgs}$`, 'i')
const runPathNode = new RegExp(`^node +${shimPath}${forwardArgs}$`, 'i')

const npmHeader = [
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0'
]
const stripExtension = 'SET PATHEXT=%PATHEXT:;.JS;=;%'

function plain(path: string): boolean {
  return !/[%^&|<>":\r\n]/.test(path) && !win32.isAbsolute(path)
}

export function parseWindowsCmdShim(contents: string): ParsedWindowsCmdShim | null {
  const lines = contents
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  let index = 0
  const at = (expected: string) => lines[index]?.toLowerCase() === expected.toLowerCase()
  const take = (expected: string) => {
    if (!at(expected)) {
      return false
    }
    index++
    return true
  }
  const match = (pattern: RegExp) => pattern.exec(lines[index++] ?? '')?.[1]

  if (take('@echo off')) {
    const header = at(npmHeader[0])
    if (header && !npmHeader.every(take)) {
      return null
    }
    if (lines.length === index + 1) {
      const target = match(direct)
      return target && plain(target) ? { kind: 'direct', target } : null
    }
    if (!header || !selectNode.test(lines[index]) || lines[index++].startsWith('@')) {
      return null
    }
    if (
      !saveLocalNode.test(lines[index++]) ||
      !take(') ELSE (') ||
      !take('SET "_prog=node"') ||
      !take(stripExtension) ||
      !take(')')
    ) {
      return null
    }
    const script = match(npmRun)
    return script && index === lines.length && plain(script) ? { kind: 'node', script } : null
  }

  take('@SETLOCAL')
  if (lines.length === index + 1) {
    const target = direct.exec(lines[index].replace(/^@/, ''))?.[1]
    return target && plain(target) ? { kind: 'direct', target } : null
  }

  let prefix: string | undefined
  if (take('@IF NOT DEFINED NODE_PATH (')) {
    const assignment = /^@SET "NODE_PATH=([^"\r\n]*)"$/i
    prefix = match(assignment)
    if (
      prefix === undefined ||
      prefix.includes('%') ||
      !take(') ELSE (') ||
      match(assignment) !== `${prefix};%NODE_PATH%` ||
      !take(')')
    ) {
      return null
    }
  }

  if (!selectNode.test(lines[index++])) {
    return null
  }
  const script = match(runLocalNode)
  if (!script || !plain(script) || !take(') ELSE (')) {
    return null
  }
  if (!take('@SETLOCAL')) {
    take('SETLOCAL')
  }
  if (!take(stripExtension) && !take(`@${stripExtension}`)) {
    return null
  }
  if (match(runPathNode) !== script || !take(')') || index !== lines.length) {
    return null
  }
  return prefix === undefined
    ? { kind: 'node', script }
    : { kind: 'node', script, nodePathPrefix: prefix }
}

function file(path: string) {
  try {
    const stats = statSync(path)
    return stats.isFile() ? stats : undefined
  } catch {
    return undefined
  }
}

function remember<T>(cache: Map<string, T>, key: string, value: T): T {
  if (cache.size >= 256) {
    cache.clear()
  }
  cache.set(key, value)
  return value
}

const shims = new Map<
  string,
  { size: number; modified: number; shim: ParsedWindowsCmdShim | null }
>()
const interpreters = new Map<string, string | null>()

function readShim(program: string) {
  const stats = file(program)
  if (!stats || stats.size > 65536) {
    return null
  }
  const { size, mtimeMs: modified } = stats
  const cached = shims.get(program)
  if (cached?.size === size && cached.modified === modified) {
    return cached.shim
  }
  try {
    const shim = parseWindowsCmdShim(readFileSync(program, 'utf8'))
    return remember(shims, program, { size, modified, shim }).shim
  } catch {
    return null
  }
}

function envKey(env: NodeJS.ProcessEnv, lowerName: string) {
  return Object.keys(env).find((key) => key.toLowerCase() === lowerName && env[key] !== undefined)
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = envKey(env, name)
  return key === undefined ? undefined : env[key]
}

function interpreter(directory: string, env: NodeJS.ProcessEnv): string | null {
  const path = envValue(env, 'path') ?? ''
  const extensions =
    envValue(env, 'pathext') || '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC'
  const key = [directory, path, extensions].join('\n')
  const cached = interpreters.get(key)
  if (cached === null || (cached !== undefined && file(cached))) {
    return cached
  }
  return remember(interpreters, key, findNode(directory, path, extensions))
}

function findNode(directory: string, path: string, pathExtensions: string): string | null {
  const local = win32.join(directory, 'node.exe')
  if (file(local)) {
    return local
  }
  const extensions = pathExtensions
    .toLowerCase()
    .split(';')
    .map((ext) => ext.trim())
    .filter((ext) => ext.startsWith('.'))
  for (const entry of path.split(';')) {
    const parent = entry.trim().replace(/^"(.*)"$/, '$1')
    if (!win32.isAbsolute(parent)) {
      continue
    }
    for (const extension of extensions) {
      const candidate = win32.join(parent, `node${extension}`)
      if (file(candidate)) {
        return extension === '.exe' ? candidate : null
      }
    }
  }
  return null
}

export function resolveWindowsCmdShim(
  program: string,
  env: NodeJS.ProcessEnv
): WindowsCmdShimResolution | null {
  if (envValue(env, 'quirky_disable_cmd_shim_resolution') || !win32.isAbsolute(program)) {
    return null
  }
  const shim = readShim(program)
  if (!shim) {
    return null
  }
  const directory = win32.dirname(program)
  if (shim.kind === 'direct') {
    const target = win32.resolve(directory, shim.target)
    return /\.(exe|com)$/i.test(target) && file(target) ? { program: target, prefixArgs: [] } : null
  }
  const script = win32.resolve(directory, shim.script)
  if (!file(script)) {
    return null
  }
  const node = interpreter(directory, env)
  if (!node) {
    return null
  }
  const resolution: WindowsCmdShimResolution = { program: node, prefixArgs: [script] }
  if (shim.nodePathPrefix) {
    const key = envKey(env, 'node_path') ?? 'NODE_PATH'
    const previous = env[key]
    resolution.env = {
      ...env,
      [key]: previous ? `${shim.nodePathPrefix};${previous}` : shim.nodePathPrefix
    }
  }
  return resolution
}
