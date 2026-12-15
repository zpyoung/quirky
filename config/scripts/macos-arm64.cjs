const { spawnSync } = require('node:child_process')

function assertAppleSiliconHost(platform = process.platform, arch = process.arch) {
  if (platform !== 'darwin' || arch !== 'arm64') {
    throw new Error(
      `Quirky requires Apple silicon and native arm64 Node.js on macOS (running ${platform}/${arch}).`
    )
  }
}

function assertAppleSiliconTarget(arch) {
  if (arch !== 'arm64') {
    throw new Error(
      `Unsupported macOS target architecture: ${arch}. Quirky requires Apple silicon (arm64).`
    )
  }
}

function macArm64BinaryProblem(binary) {
  const result = spawnSync('/usr/bin/lipo', ['-archs', binary], { encoding: 'utf8' })
  if (result.status !== 0) {
    const detail = result.error?.message ?? result.stderr.trim()
    return `Could not read Mach-O architectures for ${binary}: ${detail}`
  }
  const architectures = result.stdout.trim()
  return architectures === 'arm64'
    ? null
    : `${binary} has architectures ${architectures}, expected only arm64`
}

function assertMacArm64Binary(binary) {
  const problem = macArm64BinaryProblem(binary)
  if (problem) {
    throw new Error(problem)
  }
}

module.exports = {
  assertAppleSiliconHost,
  assertAppleSiliconTarget,
  assertMacArm64Binary,
  macArm64BinaryProblem
}
