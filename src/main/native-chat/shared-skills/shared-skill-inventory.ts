import { createHash } from 'node:crypto'
import { open, realpath } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'node:path'
import { summarizeSkillMarkdown } from '../../../shared/skill-metadata'
import type { SkillDiscoverySource } from '../../../shared/skills'
import type {
  NativeChatSkillEngine,
  SharedSkill,
  SharedSkillCopyOrigin,
  SharedSkillEngineHomes,
  SharedSkillInventory,
  SharedSkillSource
} from '../../../shared/native-chat-shared-skills'
import { discoverSkillsWithRootReach } from '../../skills/discovery'
import { CODEX_PLUGIN_CACHE_ROOT_ID } from '../../skills/fork-skill-plugin-attribution/skill-plugin-name-resolution'
import { runSkillCandidateTasks } from '../../skills/skill-candidate-concurrency'
import { stablePathId } from '../../skills/skill-discovery-sources'
import { findSkillFiles } from '../../skills/skill-root-file-walk'
import { readEnabledCodexPlugins } from './codex-enabled-plugins'
import { engineNativeRoots, isPathWithin } from './engine-native-roots'

const MAX_SKILL_FILE_BYTES = 256 * 1024
export const MAX_HASHED_SKILL_FILE_BYTES = 8 * 1024 * 1024
const QUIRKY_SKILL_WALK_DEPTH = 4
const SKILL_ENGINES: readonly NativeChatSkillEngine[] = [
  'claude',
  'codex',
  'pi',
  'opencode',
  'opencode2',
  'grok',
  'omp',
  'antigravity'
]

export type BuildSharedSkillInventoryInput = {
  homeDir: string
  workspacePath: string | null
  homes: SharedSkillEngineHomes
  unsharedSkillPaths: readonly string[]
  /** The Quirky skills folder when inline visuals are on, else null. */
  quirkySkillsRoot: string | null
}

type SkillRank = { tier: number; tie: string }

type PluginHost = 'claude' | 'codex'

type SkillCandidate = {
  realPath: string
  hash: string
  frontmatterName: string
  description: string
  rank: SkillRank
  source: SharedSkillSource
  pluginName: string | undefined
  pluginHosts: PluginHost[]
  /** Scan roots that reached this copy. */
  rootPaths: string[]
  origins: SharedSkillCopyOrigin[]
}

const QUIRKY_SOURCE: SharedSkillSource = { kind: 'quirky', label: 'Quirky' }

function rankOfSource(source: SkillDiscoverySource): SkillRank {
  if (source.sourceKind === 'repo') {
    return { tier: 1, tie: source.path }
  }
  if (source.sourceKind === 'plugin') {
    return { tier: 6, tie: source.pluginName ?? source.id }
  }
  switch (source.id) {
    case 'home-agents':
      return { tier: 2, tie: '' }
    case 'home-claude':
      return { tier: 3, tie: '' }
    case 'home-codex':
      return { tier: 4, tie: '' }
    default:
      return { tier: 5, tie: source.id }
  }
}

function compareRanks(left: SkillRank, right: SkillRank): number {
  return left.tier - right.tier || left.tie.localeCompare(right.tie)
}

function sourceTag(
  source: SkillDiscoverySource,
  pluginName: string | undefined
): SharedSkillSource {
  if (source.sourceKind === 'repo') {
    return { kind: 'project', label: 'Project' }
  }
  if (source.sourceKind === 'plugin') {
    return { kind: 'plugin', label: pluginName ?? 'plugin' }
  }
  return { kind: 'personal', label: 'Personal' }
}

function pluginHostOf(source: SkillDiscoverySource): PluginHost | null {
  if (source.id === CODEX_PLUGIN_CACHE_ROOT_ID) {
    return 'codex'
  }
  return source.sourceKind === 'plugin' ? 'claude' : null
}

/** `<plugin>@<marketplace>` for a skill under Codex's cache (`<marketplace>/<plugin>/<version>/...`). */
function codexPluginIdOf(cacheRoot: string, skillFilePath: string): string | null {
  const segments = relative(cacheRoot, skillFilePath).split(sep)
  return segments.length > 2 ? `${segments[1]}@${segments[0]}` : null
}

const HASH_READ_CHUNK_BYTES = 64 * 1024

type SkillFileReader = {
  read(
    buffer: Buffer,
    offset: number,
    length: number,
    position: number
  ): Promise<{ bytesRead: number }>
}

function unreadableFileHash(path: string, size: number, mtimeMs: number): string {
  return createHash('sha256').update(`${path}\0${size}\0${mtimeMs}`).digest('hex')
}

/** Hashes an already-open file, reading no further than the budget so a file that grows after it
 *  was sized cannot stall the scan; one that outgrows it gets the path/size/mtime hash instead. */
export async function hashSkillFileWithinBudget(
  reader: SkillFileReader,
  file: { path: string; size: number; mtimeMs: number },
  budget: number = MAX_HASHED_SKILL_FILE_BYTES
): Promise<string> {
  if (file.size > budget) {
    return unreadableFileHash(file.path, file.size, file.mtimeMs)
  }
  const hash = createHash('sha256')
  const chunk = Buffer.alloc(HASH_READ_CHUNK_BYTES)
  let position = 0
  for (;;) {
    const { bytesRead } = await reader.read(chunk, 0, chunk.length, position)
    if (bytesRead === 0) {
      return hash.digest('hex')
    }
    position += bytesRead
    if (position > budget) {
      return unreadableFileHash(file.path, file.size, file.mtimeMs)
    }
    hash.update(chunk.subarray(0, bytesRead))
  }
}

/** The first `MAX_SKILL_FILE_BYTES` for reading the metadata, and a hash over every byte so only
 *  byte-identical files count as copies. A file past `MAX_HASHED_SKILL_FILE_BYTES` is not read
 *  whole: its hash is of its path, size and mtime, so it is unique and still changes when edited. */
async function readSkillFile(path: string): Promise<{ head: Buffer; hash: string }> {
  const handle = await open(path, 'r')
  try {
    const { size, mtimeMs } = await handle.stat()
    const buffer = Buffer.alloc(Math.min(size, MAX_SKILL_FILE_BYTES))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const hash = await hashSkillFileWithinBudget(handle, { path, size, mtimeMs })
    return { head: buffer.subarray(0, bytesRead), hash }
  } finally {
    await handle.close()
  }
}

function frontmatterNameOf(content: string): string | null {
  const normalized = content.replace(/^﻿/, '').replace(/\r\n/g, '\n')
  const block = /^---\s*\n([\s\S]*?)\n---/.exec(normalized)?.[1]
  const raw = block ? /^name:\s*(.+)$/m.exec(block)?.[1]?.trim() : undefined
  const name = raw?.replace(/^(["'])(.*)\1$/, '$2').trim()
  return name || null
}

async function resolveRealPath(path: string): Promise<string> {
  return realpath(path).catch(() => path)
}

async function candidateFor(
  realPath: string,
  details: Pick<SkillCandidate, 'rank' | 'source' | 'pluginName' | 'pluginHosts' | 'rootPaths'> & {
    origins: Omit<SharedSkillCopyOrigin, 'path'>[]
  },
  knownDescription: string | null
): Promise<SkillCandidate> {
  const { head, hash } = await readSkillFile(realPath)
  const content = head.toString('utf8')
  const summary = summarizeSkillMarkdown(content)
  return {
    ...details,
    origins: details.origins.map((origin) => ({ ...origin, path: realPath })),
    realPath,
    hash,
    frontmatterName: frontmatterNameOf(content) ?? basename(dirname(realPath)),
    description: knownDescription ?? summary.description ?? ''
  }
}

async function discoveredCandidates(input: BuildSharedSkillInventoryInput): Promise<{
  candidates: SkillCandidate[]
  unreadable: number
}> {
  const { homeDir, workspacePath, homes } = input
  const [{ result: discovery, reach }, enabledCodexPlugins] = await Promise.all([
    discoverSkillsWithRootReach({
      homeDir,
      ...(workspacePath ? { cwd: workspacePath, includeCwd: true } : { includeCwd: false }),
      providerRootOverrides: {
        claude: join(homes.claude, 'skills'),
        grok: join(homes.grok, 'skills')
      },
      codexHome: homes.codex,
      piHome: homes.pi,
      claudeHome: homes.claude
    }),
    readEnabledCodexPlugins(homes.codex)
  ])
  const sourcesByPath = new Map<string, SkillDiscoverySource[]>()
  for (const source of discovery.sources) {
    if (source.exists) {
      sourcesByPath.set(source.path, [...(sourcesByPath.get(source.path) ?? []), source])
    }
  }
  const codexCacheRoot = discovery.sources.find(
    (source) => source.id === CODEX_PLUGIN_CACHE_ROOT_ID
  )?.path

  const settled = await runSkillCandidateTasks(
    discovery.skills.map((skill) => async (): Promise<SkillCandidate | null | 'unreadable'> => {
      if (skill.sourceKind === 'bundled') {
        return null
      }
      const cachePluginId =
        codexCacheRoot && isPathWithin(skill.skillFilePath, codexCacheRoot)
          ? codexPluginIdOf(codexCacheRoot, skill.skillFilePath)
          : null
      const cacheEnabled = cachePluginId !== null && enabledCodexPlugins.has(cachePluginId)
      const reaching = (skill.rootPaths ?? [skill.rootPath])
        .flatMap((path) => sourcesByPath.get(path) ?? [])
        .filter((source) => source.id !== CODEX_PLUGIN_CACHE_ROOT_ID || cacheEnabled)
      if (reaching.length === 0) {
        return null
      }
      const best = reaching.reduce((winner, source) =>
        compareRanks(rankOfSource(source), rankOfSource(winner)) < 0 ? source : winner
      )
      const pluginName = skill.pluginName
      const reachedBy = reach.get(skill.id)
      const originSources = [...reaching]
        .sort((left, right) => compareRanks(rankOfSource(left), rankOfSource(right)))
        .filter((source, index, all) => all.findIndex(({ path }) => path === source.path) === index)
      try {
        return await candidateFor(
          await resolveRealPath(skill.skillFilePath),
          {
            rank: rankOfSource(best),
            source: sourceTag(best, pluginName),
            pluginName: best.sourceKind === 'plugin' ? pluginName : undefined,
            pluginHosts: [...new Set(reaching.flatMap((source) => pluginHostOf(source) ?? []))],
            rootPaths: [...new Set(reaching.map((source) => source.path))],
            origins: originSources.map((source) => {
              const reached = reachedBy?.get(source.path)
              const originPlugin =
                source.sourceKind === 'plugin' ? (reached?.pluginName ?? pluginName) : undefined
              const host = pluginHostOf(source)
              return {
                loadPath: reached?.skillFilePath ?? skill.skillFilePath,
                source: sourceTag(source, originPlugin),
                ...(originPlugin ? { pluginName: originPlugin } : {}),
                rootPath: source.path,
                ...(host ? { pluginHost: host } : {})
              }
            })
          },
          skill.description
        )
      } catch {
        return 'unreadable'
      }
    })
  )
  return {
    candidates: settled.filter(
      (entry): entry is SkillCandidate => entry !== null && entry !== 'unreadable'
    ),
    unreadable: settled.filter((entry) => entry === 'unreadable').length
  }
}

async function quirkyCandidates(quirkySkillsRoot: string | null): Promise<{
  candidates: SkillCandidate[]
  unreadable: number
}> {
  if (!quirkySkillsRoot) {
    return { candidates: [], unreadable: 0 }
  }
  const files = await findSkillFiles(quirkySkillsRoot, QUIRKY_SKILL_WALK_DEPTH)
  const settled = await runSkillCandidateTasks(
    files.map((file) => async (): Promise<SkillCandidate | null> => {
      try {
        return await candidateFor(
          await resolveRealPath(file),
          {
            rank: { tier: 0, tie: '' },
            source: QUIRKY_SOURCE,
            pluginName: undefined,
            pluginHosts: [],
            rootPaths: [quirkySkillsRoot],
            origins: [{ loadPath: file, source: QUIRKY_SOURCE, rootPath: quirkySkillsRoot }]
          },
          null
        )
      } catch {
        return null
      }
    })
  )
  return {
    candidates: settled.filter((entry): entry is SkillCandidate => entry !== null),
    unreadable: settled.filter((entry) => entry === null).length
  }
}

function displayNameOf(candidate: SkillCandidate): string {
  return candidate.pluginName
    ? `${candidate.pluginName}:${candidate.frontmatterName}`
    : basename(dirname(candidate.realPath))
}

function enginesLoadingNatively(
  group: readonly SkillCandidate[],
  input: BuildSharedSkillInventoryInput
): NativeChatSkillEngine[] {
  return SKILL_ENGINES.filter((engine) => {
    const roots = engineNativeRoots(engine, input.homeDir, input.homes, input.workspacePath)
    return group.some(
      (candidate) =>
        candidate.rootPaths.some((path) => roots.includes(path)) ||
        roots.some((root) => isPathWithin(candidate.realPath, root)) ||
        (engine === 'claude' && candidate.pluginHosts.includes('claude')) ||
        (engine === 'codex' && candidate.pluginHosts.includes('codex'))
    )
  })
}

function mergeIdenticalCopies(
  candidates: readonly SkillCandidate[],
  input: BuildSharedSkillInventoryInput,
  unshared: ReadonlySet<string>
): { skill: SharedSkill; rank: SkillRank }[] {
  const byHash = new Map<string, SkillCandidate[]>()
  for (const candidate of candidates) {
    byHash.set(candidate.hash, [...(byHash.get(candidate.hash) ?? []), candidate])
  }
  return [...byHash.values()].map((group) => {
    const ordered = [...group].sort(
      (left, right) =>
        compareRanks(left.rank, right.rank) || left.realPath.localeCompare(right.realPath)
    )
    const canonical = ordered[0]
    const copies = [...new Set(ordered.map((candidate) => candidate.realPath))]
    const skill: SharedSkill = {
      key: stablePathId(canonical.realPath),
      displayName: displayNameOf(canonical),
      frontmatterName: canonical.frontmatterName,
      description: canonical.description,
      source: canonical.source,
      ...(canonical.pluginName ? { pluginName: canonical.pluginName } : {}),
      directoryPath: dirname(canonical.realPath),
      skillFilePath: canonical.realPath,
      copies,
      contentHash: canonical.hash,
      shared: !copies.some((copy) => unshared.has(copy)),
      nativeTo: enginesLoadingNatively(ordered, input),
      copyOrigins: ordered
        .flatMap((candidate) => candidate.origins)
        .filter(
          (origin, index, all) =>
            all.findIndex(
              ({ path, rootPath }) => path === origin.path && rootPath === origin.rootPath
            ) === index
        )
    }
    return { skill, rank: canonical.rank }
  })
}

async function resolvedUnsharedPaths(paths: readonly string[]): Promise<Set<string>> {
  const resolved = await Promise.all(paths.map(resolveRealPath))
  return new Set([...paths, ...resolved])
}

async function buildInventory(
  input: BuildSharedSkillInventoryInput
): Promise<SharedSkillInventory> {
  const [discovered, quirky, unshared] = await Promise.all([
    discoveredCandidates(input),
    quirkyCandidates(input.quirkySkillsRoot),
    resolvedUnsharedPaths(input.unsharedSkillPaths)
  ])
  const unreadable = discovered.unreadable + quirky.unreadable
  if (unreadable > 0) {
    console.warn(`[shared-skills] skipped ${unreadable} unreadable SKILL.md file(s)`)
  }
  const skills = mergeIdenticalCopies(
    [...discovered.candidates, ...quirky.candidates],
    input,
    unshared
  )
    .sort(
      (left, right) =>
        compareRanks(left.rank, right.rank) ||
        left.skill.displayName.localeCompare(right.skill.displayName) ||
        left.skill.key.localeCompare(right.skill.key)
    )
    .map((entry) => entry.skill)
  return { skills, builtAt: Date.now() }
}

/**
 * Every skill one host holds for one workspace: engine home folders, enabled Claude and Codex
 * plugins, the workspace's own folders and Quirky's bundle. A symlinked folder or an identical
 * copy is one skill whose `copies` name each file; skills the owner switched off are kept with
 * `shared: false`. `skills` runs in precedence order: Quirky, workspace folders, `~/.agents`,
 * Claude home, Codex home, other homes, then plugins. Never rejects: a failure yields an empty
 * inventory.
 */
export async function buildSharedSkillInventory(
  input: BuildSharedSkillInventoryInput
): Promise<SharedSkillInventory> {
  try {
    return await buildInventory(input)
  } catch (error) {
    console.warn(
      `[shared-skills] inventory failed: ${error instanceof Error ? error.message : String(error)}`
    )
    return { skills: [], builtAt: Date.now() }
  }
}
