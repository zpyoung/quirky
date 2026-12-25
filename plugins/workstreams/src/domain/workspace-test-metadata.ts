import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import type { TestMetadataFacts, TestMetadataLockfile } from '../contracts/test-metadata-v1'

type ReadRootFile = (relativePath: string) => Promise<string | null>

const NODE_LOCKFILES: TestMetadataLockfile[] = [
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb'
]
const PYTHON_LOCKFILES: TestMetadataLockfile[] = ['uv.lock', 'poetry.lock']
const PYTHON_FILES = ['pyproject.toml', 'pytest.ini', 'setup.cfg', 'tox.ini']
const NPM_INIT_TEST_SCRIPT = /no test specified/i

const packageManifest = z.looseObject({
  packageManager: z.string().optional(),
  scripts: z.record(z.string(), z.unknown()).optional()
})

function withoutComments(text: string): string {
  return text.replace(/^\s*[#;].*$/gm, '')
}

function hasSection(text: string, section: RegExp): boolean {
  return withoutComments(text)
    .split('\n')
    .some((line) => section.test(line.trim()))
}

function configuresPytest(file: string, text: string): boolean {
  switch (file) {
    case 'pytest.ini':
      return true
    case 'setup.cfg':
      return hasSection(text, /^\[tool:pytest\]/)
    case 'tox.ini':
      return hasSection(text, /^\[pytest\]/)
    default:
      return (
        hasSection(text, /^\[tool\.pytest(?:\.ini_options)?\]/) ||
        /(?:["']pytest\s*(?:[<>=~!;[@ ][^"']*)?["']|^\s*pytest\s*=)/m.test(withoutComments(text))
      )
  }
}

function readPackageManifest(text: string): TestMetadataFacts['node'] | 'unreadable' {
  try {
    const manifest = packageManifest.parse(JSON.parse(text))
    const script = manifest.scripts?.test
    return {
      hasTestScript:
        typeof script === 'string' &&
        script.trim().length > 0 &&
        !NPM_INIT_TEST_SCRIPT.test(script),
      packageManager: manifest.packageManager?.slice(0, 64) ?? null
    }
  } catch {
    return 'unreadable'
  }
}

/** Reads what the root manifests say about tests. Nothing in the workspace is run. */
export async function readTestMetadataFacts(read: ReadRootFile): Promise<TestMetadataFacts> {
  const facts: TestMetadataFacts = {
    node: null,
    python: null,
    cargo: null,
    lockfiles: [],
    unreadable: []
  }
  const readRoot = async (file: string): Promise<string | null> => {
    try {
      return await read(file)
    } catch {
      facts.unreadable.push(file)
      return null
    }
  }
  const readLockfiles = async (files: TestMetadataLockfile[]) => {
    for (const file of files) {
      if ((await readRoot(file)) !== null) {
        facts.lockfiles.push(file)
      }
    }
  }

  const packageJson = await readRoot('package.json')
  if (packageJson !== null) {
    const node = readPackageManifest(packageJson)
    if (node === 'unreadable') {
      facts.unreadable.push('package.json')
    } else {
      facts.node = node
    }
  }
  if (facts.node?.hasTestScript) {
    await readLockfiles(NODE_LOCKFILES)
  }

  for (const file of PYTHON_FILES) {
    const text = await readRoot(file)
    if (text === null) {
      continue
    }
    facts.python ??= { pytestConfiguredIn: [] }
    if (configuresPytest(file, text)) {
      facts.python.pytestConfiguredIn.push(file)
    }
  }
  if (facts.python?.pytestConfiguredIn.length) {
    await readLockfiles(PYTHON_LOCKFILES)
  }

  const cargoToml = await readRoot('Cargo.toml')
  if (cargoToml !== null) {
    const workspace = hasSection(cargoToml, /^\[workspace\]/)
    if (workspace || hasSection(cargoToml, /^\[package\]/)) {
      facts.cargo = { workspace }
    } else {
      facts.unreadable.push('Cargo.toml')
    }
  }
  return facts
}

/** Root manifests of one local workspace; the caller has already resolved its owning host. */
export async function readWorkspaceTestMetadata(
  workspaces: Pick<Context['workspaces'], 'inspect' | 'readFile'>,
  projectKey: string,
  workspaceId: string
): Promise<
  { status: 'read'; facts: TestMetadataFacts } | { status: 'unavailable'; reason: 'unreachable' }
> {
  const inspected = await workspaces
    .inspect({ projectKey, workspaceId, hostId: 'local' })
    .catch(() => null)
  // readFile reports a missing workspace as a missing file, which would read as "no tests".
  if (!inspected?.reachable || !inspected.exists) {
    return { status: 'unavailable', reason: 'unreachable' }
  }
  const facts = await readTestMetadataFacts(async (relativePath) => {
    const file = await workspaces.readFile({ projectKey, workspaceId, relativePath })
    return file.found ? file.content : null
  })
  return { status: 'read', facts }
}
