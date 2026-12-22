/**
 * Names and platforms shared by what Quirky ships to other machines.
 *
 * Keep this file erasable-only TypeScript: build scripts import it directly under Node's type
 * stripping, which rejects enums, namespaces, and parameter properties.
 */

/** Every host platform Quirky bundles programs for. */
export const REMOTE_BUNDLE_PLATFORMS = ['linux-x64', 'linux-arm64', 'darwin-arm64'] as const

export type RemoteBundlePlatform = (typeof REMOTE_BUNDLE_PLATFORMS)[number]

export const OPENCODE_SQLITE_READER_FILENAME = 'opencode-sqlite-reader.cjs'
