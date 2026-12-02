import { randomBytes } from 'node:crypto'
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { isDefinitiveAbsence } from '../../../shared/definitive-filesystem-absence'
import type {
  SharedSkill,
  SharedSkillBundle,
  SharedSkillEngineView,
  SharedSkillLaunchSnapshot,
  SharedSkillViewEntry
} from '../../../shared/native-chat-shared-skills'

const BUNDLES_DIR_NAME = 'native-chat-skill-bundles'
const SNAPSHOT_FILE_NAME = 'snapshot.json'
const SHARED_PLUGIN_NAME = 'quirky-shared'
const QUIRKY_PLUGIN_NAME = 'quirky-native-chat'
const TEMP_INFIX = '.tmp-'
const STALE_TEMP_MS = 10 * 60_000
const PRIVATE_DIR_MODE = 0o700

const SnapshotSchema = z.object({
  builtAt: z.number(),
  entries: z.array(
    z.object({
      key: z.string(),
      contentHash: z.string(),
      state: z.enum(['native', 'delivered', 'pickToUse'])
    })
  )
})

function bundlesRoot(stateDirectory: string): string {
  return join(stateDirectory, BUNDLES_DIR_NAME)
}

function isSafeSegment(segment: string): boolean {
  return (
    segment !== '' &&
    segment !== '.' &&
    segment !== '..' &&
    !segment.includes('/') &&
    !segment.includes('\\') &&
    !segment.includes('\0')
  )
}

/** What a launch records about a view: every entry's key, content hash and state, native and
 *  Quirky ones included, so a later view can be compared against what the engine received. */
export function buildSharedSkillLaunchSnapshot(
  view: SharedSkillEngineView,
  builtAt: number = Date.now()
): SharedSkillLaunchSnapshot {
  return {
    builtAt,
    entries: view.entries.map(({ skill, state }) => ({
      key: skill.key,
      contentHash: skill.contentHash,
      state
    }))
  }
}

function isBundled(
  entry: SharedSkillViewEntry
): entry is SharedSkillViewEntry & { linkName: string } {
  return (
    entry.state === 'delivered' &&
    entry.skill.source.kind !== 'quirky' &&
    entry.linkName !== undefined
  )
}

async function isSymlink(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSymbolicLink()
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return false
    }
    throw error
  }
}

async function privateDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: PRIVATE_DIR_MODE })
  await chmod(path, PRIVATE_DIR_MODE)
}

async function linkSkillFolder(parent: string, name: string, skill: SharedSkill): Promise<void> {
  await privateDirectory(parent)
  // the first skill to claim a folder name keeps it
  await symlink(skill.directoryPath, join(parent, name), 'dir').catch((error: unknown) => {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
      throw error
    }
  })
}

async function writePluginManifest(pluginDir: string, name: string): Promise<void> {
  const manifestDir = join(pluginDir, '.claude-plugin')
  await privateDirectory(manifestDir)
  await writeFile(
    join(manifestDir, 'plugin.json'),
    `${JSON.stringify({ name, description: 'Skills Quirky shares across native chats' })}\n`,
    'utf8'
  )
}

function layoutOf(root: string): SharedSkillBundle {
  return {
    root,
    skillRoot: join(root, 'roots'),
    claudeAddDir: join(root, 'claude'),
    claudePluginDirs: [],
    pluginDir: join(root, 'plugin')
  }
}

async function populate(
  root: string,
  entries: readonly (SharedSkillViewEntry & { linkName: string })[]
): Promise<string[]> {
  const layout = layoutOf(root)
  await privateDirectory(layout.skillRoot)
  await privateDirectory(join(layout.claudeAddDir, '.claude', 'skills'))
  await writePluginManifest(layout.pluginDir, SHARED_PLUGIN_NAME)
  const pluginNames: string[] = []
  for (const { skill, linkName } of entries) {
    await linkSkillFolder(layout.skillRoot, linkName, skill)
    await linkSkillFolder(join(layout.pluginDir, 'skills'), linkName, skill)
    if (skill.source.kind !== 'plugin') {
      await linkSkillFolder(join(layout.claudeAddDir, '.claude', 'skills'), linkName, skill)
      continue
    }
    const pluginName = skill.pluginName ?? skill.source.label
    if (!isSafeSegment(pluginName)) {
      continue
    }
    const pluginDir = join(root, 'claude-plugins', pluginName)
    if (!pluginNames.includes(pluginName)) {
      await writePluginManifest(pluginDir, pluginName)
      pluginNames.push(pluginName)
    }
    await linkSkillFolder(join(pluginDir, 'skills'), basename(skill.directoryPath), skill)
  }
  return pluginNames
}

function quirkyLayoutOf(root: string): NonNullable<SharedSkillBundle['quirky']> {
  return { skillRoot: join(root, 'quirky-roots'), pluginDir: join(root, 'quirky-plugin') }
}

/** Only the folders of the Quirky skills still shared, so a skill the owner switched off is never
 *  in front of the engine. Folder names are the skills' own, which is what names a Claude plugin
 *  skill `quirky-native-chat:<folder>`. */
async function populateQuirky(root: string, skills: readonly SharedSkill[]): Promise<void> {
  const layout = quirkyLayoutOf(root)
  await privateDirectory(layout.skillRoot)
  await writePluginManifest(layout.pluginDir, QUIRKY_PLUGIN_NAME)
  await privateDirectory(join(layout.pluginDir, 'skills'))
  for (const skill of skills) {
    const folder = basename(skill.directoryPath)
    if (isSafeSegment(folder)) {
      await linkSkillFolder(layout.skillRoot, folder, skill)
      await linkSkillFolder(join(layout.pluginDir, 'skills'), folder, skill)
    }
  }
}

async function replaceBundle(target: string, built: string): Promise<void> {
  const aside = `${target}.old-${randomBytes(6).toString('hex')}`
  let movedAside = false
  try {
    await rename(target, aside)
    movedAside = true
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
  try {
    await rename(built, target)
  } catch (error) {
    if (movedAside) {
      await rename(aside, target).catch(() => undefined)
    }
    throw error
  }
  if (movedAside) {
    await rm(aside, { recursive: true, force: true })
  }
}

/**
 * Builds a chat's symlink bundle under `<stateDirectory>/native-chat-skill-bundles/<sessionId>/`
 * and returns where each engine channel finds its part. Only skill folders are linked, and only
 * into Quirky's own state folder: engine-owned folders are never written. The folder is built
 * beside the old one and swapped in, so an engine never sees a half-built bundle. The launch
 * snapshot is saved in it even when nothing is delivered. `quirkySkills` is set only when some
 * Quirky skill is switched off: it names the ones still shared, which the bundle then carries as
 * links of their own. Returns null when no non-Quirky entry is delivered and no `quirkySkills`
 * were given, and never rejects: a failure is logged and the engine starts without the bundle.
 */
export async function materializeSharedSkillBundle(input: {
  stateDirectory: string
  sessionId: string
  view: SharedSkillEngineView
  quirkySkills?: readonly SharedSkill[] | null
}): Promise<SharedSkillBundle | null> {
  const { stateDirectory, sessionId, view, quirkySkills } = input
  if (!isSafeSegment(sessionId)) {
    console.warn('[shared-skills] bundle skipped: session id is not a safe folder name')
    return null
  }
  const parent = bundlesRoot(stateDirectory)
  const target = join(parent, sessionId)
  const temporary = join(parent, `${sessionId}${TEMP_INFIX}${randomBytes(6).toString('hex')}`)
  try {
    // a planted link would redirect the bundle's writes and chmod outside the state folder
    if ((await isSymlink(parent)) || (await isSymlink(target))) {
      console.warn('[shared-skills] bundle skipped: bundle folder is a symlink')
      return null
    }
    await privateDirectory(parent)
    await privateDirectory(temporary)
    const delivered = view.entries.filter(isBundled)
    const pluginNames = await populate(temporary, delivered)
    if (quirkySkills) {
      await populateQuirky(temporary, quirkySkills)
    }
    await writeFile(
      join(temporary, SNAPSHOT_FILE_NAME),
      JSON.stringify(buildSharedSkillLaunchSnapshot(view)),
      'utf8'
    )
    await replaceBundle(target, temporary)
    if (delivered.length === 0 && !quirkySkills) {
      return null
    }
    return {
      ...layoutOf(target),
      claudePluginDirs: pluginNames.map((name) => join(target, 'claude-plugins', name)),
      ...(quirkySkills ? { quirky: quirkyLayoutOf(target) } : {})
    }
  } catch (error) {
    await rm(temporary, { recursive: true, force: true }).catch(() => undefined)
    console.warn(
      `[shared-skills] bundle failed: ${error instanceof Error ? error.message : String(error)}`
    )
    return null
  }
}

/** What the chat's engine last received, read back from its bundle folder; null when there is no
 *  readable snapshot. Never rejects. */
export async function readSharedSkillLaunchSnapshot(
  stateDirectory: string,
  sessionId: string
): Promise<SharedSkillLaunchSnapshot | null> {
  if (!isSafeSegment(sessionId)) {
    return null
  }
  try {
    const raw = await readFile(
      join(bundlesRoot(stateDirectory), sessionId, SNAPSHOT_FILE_NAME),
      'utf8'
    )
    const parsed = SnapshotSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/**
 * Removes the bundle of every chat that is no longer live, plus build leftovers an interrupted
 * run abandoned. A folder modified in the last ten minutes is kept even when its chat is not in
 * the set: the caller's snapshot of live chats can predate a chat that just started. Symlinks
 * inside a bundle are removed as links, never followed. Never rejects.
 */
export async function sweepSharedSkillBundles(
  stateDirectory: string,
  liveSessionIds: ReadonlySet<string>
): Promise<void> {
  const parent = bundlesRoot(stateDirectory)
  try {
    if (!(await lstat(parent)).isDirectory()) {
      return
    }
    const now = Date.now()
    for (const entry of await readdir(parent, { withFileTypes: true })) {
      if (!entry.isDirectory() || liveSessionIds.has(entry.name)) {
        continue
      }
      const path = join(parent, entry.name)
      const recent = now - (await stat(path)).mtimeMs < STALE_TEMP_MS
      if (recent) {
        continue
      }
      await rm(path, { recursive: true, force: true }).catch((error: unknown) => {
        console.warn(
          `[shared-skills] bundle sweep failed for one folder: ${error instanceof Error ? error.message : String(error)}`
        )
      })
    }
  } catch {
    // a missing or unreadable bundles folder has nothing to sweep
  }
}
