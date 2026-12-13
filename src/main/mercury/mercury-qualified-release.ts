import {
  parseMercuryQualifiedRelease,
  type MercuryQualifiedRelease
} from './mercury-runtime-release'

/** The signed Mercury release this build installs: `{tag, manifest}`, where `manifest` is the
 *  detached `mercury-manifest.json` the signing workflow kept for that fork release. Null until a
 *  release passes signed qualification; while null, Mercury is unavailable and nothing installs. */
const QUALIFIED_RELEASE: unknown = null

export const MERCURY_QUALIFIED_RELEASE: MercuryQualifiedRelease | null =
  parseMercuryQualifiedRelease(QUALIFIED_RELEASE)
