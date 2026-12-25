import type { SourceOmission } from '../../shared/plugins/source-snapshots'
import { isRegenerableEntry, isRegenerablePath } from '../regenerable-local-paths'

const SECRET_DIRECTORIES = new Set(['.ssh', '.aws', '.gnupg', '.azure', '.kube', '.gcloud'])
const SECRET_NAMES = new Set([
  '.dockercfg',
  '.envrc',
  '.git-credentials',
  '.htpasswd',
  '.netrc',
  '.npmrc',
  '.pgpass',
  '.pypirc',
  '.yarnrc.yml',
  '_netrc',
  'credentials',
  'kubeconfig'
])
const SECRET_NAME =
  /^(?:id_(?:rsa|dsa|ecdsa|ed25519).*|(?:client[-_]?secret|service[-_]?account|credentials|secrets?)(?:[-_.].*)?\.(?:json|ya?ml|toml|ini|env|txt))$/
const SECRET_SUFFIX =
  /\.(?:pem|key|p8|p12|pfx|ppk|jks|keystore|kdbx|gpg|asc|mobileprovision|tfstate|tfvars|secrets?)$/
const ENV_FILE = /^\.env(?:[._-]|$)|\.env$/
const ENV_TEMPLATE = /\.(?:example|sample|template|dist)$/
const GENERATED_NAME =
  /^(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$|\.(?:min\.(?:js|css|mjs)|map|generated\.[a-z]+)$/

function directoryExclusion(segments: readonly string[]): SourceOmission | null {
  if (segments.some((segment) => SECRET_DIRECTORIES.has(segment))) {
    return 'secret'
  }
  return segments.includes('node_modules') ? 'generated' : null
}

/** Why a file is withheld by its name alone, so the answer never shows whether it exists. */
export function sourcePathExclusion(relativePath: string): SourceOmission | null {
  const segments = relativePath.toLowerCase().split('/')
  const name = segments.pop() ?? ''
  if (
    SECRET_NAMES.has(name) ||
    SECRET_NAME.test(name) ||
    SECRET_SUFFIX.test(name) ||
    (ENV_FILE.test(name) && !ENV_TEMPLATE.test(name)) ||
    (name === 'config.json' && segments.at(-1) === '.docker')
  ) {
    return 'secret'
  }
  return directoryExclusion(segments) ?? (GENERATED_NAME.test(name) ? 'generated' : null)
}

/** A folder without Git has no ignore rules, so build and dependency output is known by name. */
export function plainFolderExclusion(
  relativePath: string,
  isDirectory: boolean
): SourceOmission | null {
  if (isDirectory) {
    const segments = relativePath.split('/')
    return (
      directoryExclusion(segments.map((segment) => segment.toLowerCase())) ??
      (isRegenerableEntry(segments.at(-1) ?? '', true) ? 'generated' : null)
    )
  }
  return sourcePathExclusion(relativePath) ?? (isRegenerablePath(relativePath) ? 'generated' : null)
}

/** Why a file nobody listed is withheld, going by its name in that kind of workspace. */
export function exclusionByName(
  kind: 'git' | 'folder',
  relativePath: string
): SourceOmission | null {
  return kind === 'git'
    ? sourcePathExclusion(relativePath)
    : plainFolderExclusion(relativePath, false)
}
