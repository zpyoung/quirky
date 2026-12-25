import { createHash, randomUUID } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import type { Context } from '@quirky/plugin-sdk'
import { bareWorkspaceId, type WorkspaceMember } from './workspace-members'

const PATHS_FILE = '.quirky-ownership-paths'
const FOLDER_FILE_LIMIT = 200

export type ObservedChange = {
  /** The commit the owners' files were read at; for a folder, a digest of what was read. */
  baseline: string
  candidate: {
    base: string
    head: string
    tree: string
    files: { path: string; oid: string }[]
  } | null
  /** SHA-256 of each mapped file at the baseline. Null is a missing file. */
  evidence: Record<string, string | null>
  /** Digests of the planned files, for a folder that has no diff. */
  plannedFiles: { path: string; oid: string }[]
}
export type Observation =
  | { state: 'observed'; change: ObservedChange }
  | { state: 'unreadable'; reason: string }

/**
 * Objects for uncommitted files go to a scratch store, never into the person's repository. The
 * output is compressed because the host keeps only its last 32 KiB, and a cut stream can't expand.
 */
const READ_CHANGE = `set -e
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mv ${PATHS_FILE} "$work/paths"
base=$(git merge-base "$OWNERSHIP_REF" HEAD) || exit 71
objects=$(git rev-parse --path-format=absolute --git-path objects)
mkdir "$work/objects"
export GIT_OBJECT_DIRECTORY="$work/objects" GIT_ALTERNATE_OBJECT_DIRECTORIES="$objects"
git add -A
tree=$(git write-tree)
{
  printf 'base %s\\nhead %s\\ntree %s\\n' "$base" "$(git rev-parse HEAD)" "$tree"
  while IFS= read -r path; do
    if git cat-file -e "$base:$path" 2>/dev/null; then
      digest=$(git cat-file blob "$base:$path" | shasum -a 256)
      printf 'file %s %s\\n' "\${digest%% *}" "$path"
    else
      printf 'file - %s\\n' "$path"
    fi
  done < "$work/paths"
  printf '\\n'
  git diff --no-renames --no-ext-diff --raw --no-abbrev -z "$base" "$tree"
  printf 'end'
} > "$work/report"
gzip -9 -c "$work/report" | base64
`

function parseReport(encoded: string): ObservedChange | null {
  let report: string
  try {
    report = gunzipSync(Buffer.from(encoded.replace(/\s/g, ''), 'base64')).toString('utf8')
  } catch {
    return null
  }
  const split = report.indexOf('\n\n')
  const header = report.slice(0, split).split('\n')
  const fields = report.slice(split + 2).split('\0')
  if (split === -1 || fields.pop() !== 'end' || fields.length % 2 !== 0) {
    return null
  }
  const value = (name: string) =>
    header.find((line) => line.startsWith(`${name} `))?.slice(name.length + 1) ?? ''
  const evidence: Record<string, string | null> = {}
  for (const line of header) {
    const file = /^file (-|[0-9a-f]{64}) (.+)$/.exec(line)
    if (file?.[1] && file[2]) {
      evidence[file[2]] = file[1] === '-' ? null : file[1]
    }
  }
  const files: { path: string; oid: string }[] = []
  for (let index = 0; index < fields.length; index += 2) {
    const [, mode, , oid] = (fields[index] ?? '').split(' ')
    const path = fields[index + 1]
    if (!mode || !oid || !path) {
      return null
    }
    files.push({ path, oid: `${mode}:${oid}` })
  }
  const base = value('base')
  return {
    baseline: base,
    candidate: { base, head: value('head'), tree: value('tree'), files },
    evidence,
    plannedFiles: []
  }
}

async function observeGit(
  context: Pick<Context, 'executionSnapshots'>,
  projectKey: string,
  workspaceId: string,
  integrationRef: string,
  evidencePaths: readonly string[]
): Promise<Observation> {
  const run = await context.executionSnapshots.run({
    operationId: `ownership-${randomUUID()}`,
    projectKey,
    workspaceId,
    overlays: [
      { relativePath: PATHS_FILE, content: evidencePaths.map((path) => `${path}\n`).join('') }
    ],
    env: { OWNERSHIP_REF: integrationRef },
    command: READ_CHANGE,
    timeoutSeconds: 120
  })
  if (run.status === 'unavailable') {
    return { state: 'unreadable', reason: run.reason }
  }
  if (run.sourceChanged) {
    return { state: 'unreadable', reason: 'changed_while_reading' }
  }
  if (run.exitCode === 71) {
    return { state: 'unreadable', reason: 'integration_ref_missing' }
  }
  const change = run.exitCode === 0 && !run.timedOut ? parseReport(run.stdout) : null
  return change
    ? { state: 'observed', change }
    : { state: 'unreadable', reason: run.exitCode === 0 ? 'diff_too_large' : 'git_failed' }
}

async function observeFolder(
  context: Pick<Context, 'workspaces'>,
  projectKey: string,
  member: WorkspaceMember,
  evidencePaths: readonly string[],
  plannedPaths: readonly string[]
): Promise<Observation> {
  const paths = [...new Set([...evidencePaths, ...plannedPaths])]
  if (paths.length > FOLDER_FILE_LIMIT) {
    return { state: 'unreadable', reason: 'too_many_files' }
  }
  const digests: Record<string, string | null> = {}
  for (const relativePath of paths) {
    const file = await context.workspaces.readFile({
      projectKey,
      workspaceId: bareWorkspaceId(member.workspaceId),
      relativePath
    })
    digests[relativePath] = file.found ? file.sha256 : null
  }
  const evidence = Object.fromEntries(evidencePaths.map((path) => [path, digests[path] ?? null]))
  return {
    state: 'observed',
    change: {
      baseline: createHash('sha256').update(JSON.stringify(evidence)).digest('hex'),
      candidate: null,
      evidence,
      plannedFiles: plannedPaths.map((path) => ({ path, oid: digests[path] ?? 'missing' }))
    }
  }
}

/** Reads what a workspace changes. Anything it can't read is named, never treated as no change. */
export async function observeChange(
  context: Pick<Context, 'executionSnapshots' | 'workspaces'>,
  projectKey: string,
  member: WorkspaceMember,
  request: {
    integrationRef: string | null
    evidencePaths: readonly string[]
    plannedPaths: readonly string[]
  }
): Promise<Observation> {
  try {
    if (member.kind === 'git' && !request.integrationRef) {
      return { state: 'unreadable', reason: 'integration_ref_missing' }
    }
    const observed = await observeGit(
      context,
      projectKey,
      member.workspaceId,
      request.integrationRef ?? '',
      request.evidencePaths
    )
    // A project can be a folder too, and only the host knows which folders are on this machine.
    return observed.state === 'unreadable' && observed.reason === 'folder_workspace'
      ? await observeFolder(
          context,
          projectKey,
          member,
          request.evidencePaths,
          request.plannedPaths
        )
      : observed
  } catch (error) {
    if (error instanceof Error && error.message.includes('scope_denied')) {
      throw error
    }
    return { state: 'unreadable', reason: 'read_failed' }
  }
}
