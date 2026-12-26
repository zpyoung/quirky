const CREDENTIAL_FOLDER =
  /(?:^|\/)(?:\.(?:ssh|aws|gnupg|azure|kube|gcloud|password-store)|library\/keychains|\.config\/(?:gh|gcloud|op))(?:\/|$)/
const CREDENTIAL_PATH =
  /(?:^|\/)(?:\.docker\/config\.json|\.codex\/auth\.json|\.(?:cargo|gem)\/credentials[^/]*)$/
const CREDENTIAL_NAMES = new Set([
  '.dockercfg',
  '.envrc',
  '.git-credentials',
  '.htpasswd',
  '.my.cnf',
  '.netrc',
  '.npmrc',
  '.pgpass',
  '.pypirc',
  '.terraformrc',
  '.vault-token',
  '.yarnrc.yml',
  '_netrc',
  'credentials',
  'kubeconfig'
])
const CREDENTIAL_NAME =
  /^(?:id_(?:rsa|dsa|ecdsa|ed25519).*|(?:application_default_credentials|client[-_]?secret|service[-_]?account|\.?credentials|secrets?)(?:[-_.].*)?\.(?:json|ya?ml|toml|ini|env|txt))$/
const CREDENTIAL_SUFFIX =
  /\.(?:pem|key|p8|p12|pfx|ppk|jks|keystore|kdbx|gpg|asc|mobileprovision|tfstate|tfvars|secrets?)$/
const ENV_FILE = /^\.env(?:[._-]|$)|\.env$/
const ENV_TEMPLATE = /\.(?:example|sample|template|dist)$/

/** Whether a path is, or is inside, a folder that usually holds passwords or keys. */
export function isCredentialFolder(path: string): boolean {
  return CREDENTIAL_FOLDER.test(path.toLowerCase())
}

/** Whether a file usually holds passwords or keys, by its name alone: it may be on another host. */
export function isCredentialFile(path: string): boolean {
  const lowered = path.toLowerCase()
  const name = lowered.slice(lowered.lastIndexOf('/') + 1)
  return (
    CREDENTIAL_FOLDER.test(lowered) ||
    CREDENTIAL_PATH.test(lowered) ||
    CREDENTIAL_NAMES.has(name) ||
    CREDENTIAL_NAME.test(name) ||
    CREDENTIAL_SUFFIX.test(name) ||
    (ENV_FILE.test(name) && !ENV_TEMPLATE.test(name))
  )
}
