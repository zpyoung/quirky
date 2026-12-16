import { DARWIN_SERVER_TARGET } from '../../src/shared/node-runtime-pin.ts'
import { assertAppleSiliconHost } from './macos-arm64.cjs'

/** The build host's own server target (src/shared/node-runtime-pin.ts SERVER_TARGETS). */
export function currentTarget() {
  if (process.platform === 'darwin') {
    assertAppleSiliconHost()
    return DARWIN_SERVER_TARGET
  }
  if (process.platform === 'win32') {
    return `win32-${process.arch}`
  }
  if (process.platform !== 'linux') {
    throw new Error(`Unsupported server platform: ${process.platform}`)
  }
  const glibc = process.report?.getReport()?.header?.glibcVersionRuntime
  return `linux-${process.arch}-${glibc ? 'glibc' : 'musl'}`
}

export function standaloneServerTarget() {
  assertAppleSiliconHost()
  const target = process.env.QUIRKYD_BUILD_TARGET ?? DARWIN_SERVER_TARGET
  if (target !== DARWIN_SERVER_TARGET) {
    throw new Error(`Unsupported standalone target ${target}; use ${DARWIN_SERVER_TARGET}`)
  }
  return target
}
