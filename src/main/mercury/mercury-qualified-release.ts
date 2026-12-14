import {
  parseMercuryQualifiedRelease,
  type MercuryQualifiedRelease
} from './mercury-runtime-release'

/** The signed Mercury release this build installs: `{tag, manifest}`, where `manifest` is the
 *  detached `mercury-manifest.json` the signing workflow published with that fork release, verbatim.
 *  Null means Mercury is unavailable and nothing installs. */
const QUALIFIED_RELEASE: unknown = {
  tag: 'quirky-mercury-0.3.0-5c61908b4130',
  manifest: {
    schemaVersion: 1,
    kind: 'quirky-mercury-runtime',
    name: 'mercury-gateway-quirky-managed',
    version: '0.3.0',
    target: 'aarch64-apple-darwin',
    upstream: {
      repository: 'itsflownium/mercury-hermes-rust-rewrite',
      sha: 'cda9167e28368f1bad57dbb8a8d123897c94ff51'
    },
    fork: {
      repository: 'zpyoung/mercury-hermes-rust-rewrite',
      sha: '5c61908b4130405909786b1bfe79191d37ebf374'
    },
    rust: {
      cargo: 'cargo 1.100.1 (3acc79c0c 2026-11-05)',
      rustc: 'rustc 1.100.1 (20ddd0171 2026-11-25)'
    },
    profile: 'release',
    features: ['quirky-managed', 'reliquary'],
    unsupportedCapabilities: [
      'python_plugins',
      'python_memory',
      'python_cron_scripts',
      'python_host_discovery',
      'plugin_auto_update',
      'plugin_catalog',
      'python_execution',
      'reliquary_memory',
      'unmetered_skill_drafting'
    ],
    runtimeAuthorization: {
      contract: 'execution-policy-v1',
      methods: ['session.policy.bind', 'session.policy.get', 'session.policy.revoke'],
      required: true,
      supportedVersions: [1]
    },
    wireContract: {
      name: 'hermes-gateway-v1',
      version: '0.3.0'
    },
    minimumQuirkyBuild: '2026.1212.0',
    profileSchema: {
      max: 1,
      min: 1
    },
    nativeLibraries: {
      dynamic: [
        '/System/Library/Frameworks/CoreFoundation.framework/Versions/A/CoreFoundation',
        '/System/Library/Frameworks/Security.framework/Versions/A/Security',
        '/usr/lib/libSystem.B.dylib',
        '/usr/lib/libiconv.2.dylib'
      ],
      static: [
        {
          crate: 'libsqlite3-sys',
          links: 'sqlite3',
          version: '0.40.0'
        },
        {
          crate: 'rayon-core',
          links: 'rayon-core',
          version: '1.13.0'
        },
        {
          crate: 'ring',
          links: 'ring_core_0_17_14_',
          version: '0.17.14'
        }
      ]
    },
    archive: {
      name: 'mercury-gateway-0.3.0-darwin-arm64.tar.gz',
      sha256: '42cc58c7fcfd6b5d42c1bda0fa965c37d91b052ad976009aeecaef2ee25d1adb',
      size: 24803518
    },
    binary: {
      path: 'hermes-gateway',
      sha256: '4b57952ca2197a5b33b5ebf729be53c2947c3c58a0952b4e0c0dad61338b023d',
      size: 56088400,
      unsignedSha256: '58b0676494c16a1e1efbf98a5c4c74e66c1c7a5a67c934b32e267cd467a1ea22',
      identifier: 'com.zpyoung.quirky.mercury-gateway',
      teamId: '89BDXMGPG6',
      hardenedRuntime: true,
      notarization: {
        submissionId: '57caa767-b6f2-4b51-88b7-4f9da1a34ea6',
        status: 'Accepted'
      }
    },
    files: [
      {
        path: 'DIVERGENCES.md',
        sha256: '13f6b17b787e6b410b8875f89d68f37f26326938eb500b31ceb2c7b3d1ff234d',
        size: 10950
      },
      {
        path: 'LICENSE',
        sha256: 'b78df26330f705aa755025704bace4bbfe99d23dc18178647ff3606e99b8ca0e',
        size: 1065
      },
      {
        path: 'LICENSE-HERMES-AGENT',
        sha256: 'a849f54e0649311d883ac77e82dcd79b9e6fa31d181e7fae169c030cf53fde5e',
        size: 1115
      },
      {
        path: 'LODESTONE-LICENSE',
        sha256: '0649604c82dd569756902d94b154029cd1a6157c89693f73ecdc386770dc555f',
        size: 1072
      },
      {
        path: 'RELIQUARY-MPL-2.0',
        sha256: '3f3d9e0024b1921b067d6f7f88deb4a60cbe7a78e76c64e3f1d7fc3b779b9d04',
        size: 16726
      },
      {
        path: 'RELIQUARY-NOTICE',
        sha256: 'd7878946e35b4e5a5cfc7d1c5e4da1bf46968aba0f7b87517e6cc1e1e2cf51e6',
        size: 1255
      },
      {
        path: 'SOURCE-OFFER',
        sha256: 'd45498f232ece278d011e3474a3a2eb07dcf418a02a5b9c6a0b85bcca362ca2d',
        size: 7883
      },
      {
        path: 'THIRD-PARTY-NOTICES',
        sha256: '77d480cd492537d5ec83d44f357f18024b060870bdb9ea7689057f38e0942cc4',
        size: 3852845
      },
      {
        path: 'hermes-gateway',
        sha256: '4b57952ca2197a5b33b5ebf729be53c2947c3c58a0952b4e0c0dad61338b023d',
        size: 56088400
      },
      {
        path: 'mercury-build.json',
        sha256: 'dbe01e179086af6d0331aa2d4928157c59e284fe483aff34daef85532c3cf6bf',
        size: 3772
      }
    ],
    buildRecordSha256: 'dbe01e179086af6d0331aa2d4928157c59e284fe483aff34daef85532c3cf6bf',
    rollback: {
      kind: 'none',
      reason: 'first managed Mercury qualification'
    },
    provenance: {
      repository: 'zpyoung/quirky',
      sha: '2acb6530cc12cffd806db76f03b0289a064bb7eb',
      ref: 'refs/heads/avatar-bots-mercury',
      event: 'push',
      workflow:
        'zpyoung/quirky/.github/workflows/mercury-runtime-release.yml@refs/heads/avatar-bots-mercury',
      runId: '49135900241',
      runAttempt: '1',
      unsignedArtifactDigest: 'bf443364f522e7f0bb938d0fbac31b4c695cb1f231ab2e4015ff87d07d11fa05'
    }
  }
}

export const MERCURY_QUALIFIED_RELEASE: MercuryQualifiedRelease | null =
  parseMercuryQualifiedRelease(QUALIFIED_RELEASE)

/** SHA-256 of the published `mercury-manifest.json` bytes for that release. The parsed manifest
 *  keeps only the fields Quirky reads, so only this digest holds the provenance and notarization
 *  record to what the signing workflow published. */
export const MERCURY_QUALIFIED_MANIFEST_SHA256 =
  '1e39b468dfe393711a4c527221db758fcaf10db87f189c225682d98a755a8dbe'
