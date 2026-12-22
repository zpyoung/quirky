// Kept apart from update-node-runtime-pin.mjs so the offline check does not load its build graph.

/** Node's platform suffix for each server target. */
export const NODE_DIST_PLATFORMS = {
  'darwin-arm64': 'darwin-arm64',
  'linux-arm64-glibc': 'linux-arm64',
  'linux-x64-glibc': 'linux-x64',
  'linux-arm64-musl': 'linux-arm64-musl',
  'linux-x64-musl': 'linux-x64-musl',
  'linux-x64-glibc217': 'linux-x64-glibc-217'
}

export function nodeDistArchiveName(version, target) {
  if (!Object.hasOwn(NODE_DIST_PLATFORMS, target)) {
    throw new Error(`No Node distribution archive for ${target}`)
  }
  // Why .tar.gz over .tar.xz: every POSIX host can extract gzip; xz is not guaranteed.
  return `node-v${version}-${NODE_DIST_PLATFORMS[target]}.tar.gz`
}
