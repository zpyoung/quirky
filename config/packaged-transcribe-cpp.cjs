const { cpSync } = require('node:fs')
const { join } = require('node:path')

const TRANSCRIBE_CPP_PACKAGES = require('../src/shared/speech/native-recognizer/transcribe-cpp-packages.json')

/**
 * The packages the speech host loads transcribe-cpp from, in load order: the ESM binding, koffi
 * (its FFI), koffi's prebuilt addon, and the target's native libraries. Each resolves from the
 * previous one's directory, as Node does at runtime. Null where the target ships no transcribe-cpp.
 */
function transcribeCppRuntimePackages(readPackage, electronPlatformName, architecture) {
  const native = TRANSCRIBE_CPP_PACKAGES[`${electronPlatformName}-${architecture}`]
  if (!native) {
    return null
  }
  const binding = readPackage('transcribe-cpp')
  const koffi = readPackage('koffi', binding.packageDir)
  const koffiAddon = readPackage(
    `@koromix/koffi-${electronPlatformName}-${architecture}`,
    koffi.packageDir
  )
  const nativeLibraries = readPackage(native, binding.packageDir)
  return [binding, koffi, koffiAddon, nativeLibraries]
}

/** Copy transcribe-cpp into the slice's resources/node_modules, outside asar where koffi can dlopen it. */
function copyPackagedTranscribeCpp(readPackage, resourcesDir, electronPlatformName, architecture) {
  // beforePack's assertPackagedNativeVariantsInstalled already failed any real build missing these;
  // only an afterPack driven without it (packaging tests) gets here without them.
  if (missingTranscribeCppPackages(readPackage, electronPlatformName, architecture).length > 0) {
    return
  }
  const packages = transcribeCppRuntimePackages(readPackage, electronPlatformName, architecture)
  if (!packages) {
    return
  }
  for (const { name, packageDir } of packages) {
    const target = join(resourcesDir, 'node_modules', ...name.split('/'))
    cpSync(packageDir, target, { recursive: true, dereference: true })
  }
}

/** The transcribe-cpp packages a target needs that this install lacks (install:release adds other CPUs). */
function missingTranscribeCppPackages(readPackage, electronPlatformName, architecture) {
  try {
    transcribeCppRuntimePackages(readPackage, electronPlatformName, architecture)
    return []
  } catch (error) {
    return [String(error.message ?? error)]
  }
}

module.exports = {
  copyPackagedTranscribeCpp,
  missingTranscribeCppPackages
}
