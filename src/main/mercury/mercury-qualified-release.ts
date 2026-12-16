import {
  parseMercuryQualifiedRelease,
  type MercuryQualifiedRelease
} from './mercury-runtime-release'

/** The signed Mercury release this build installs: `{tag, manifest}`, where `manifest` is the
 *  detached `mercury-manifest.json` the signing workflow published with that fork release, verbatim.
 *  Null means Mercury is unavailable and nothing installs. */
const QUALIFIED_RELEASE: unknown = {
  tag: 'quirky-mercury-0.3.1-9e6366c81e76',
  manifest: {
    schemaVersion: 1,
    kind: 'quirky-mercury-runtime',
    name: 'mercury-gateway-quirky-managed',
    version: '0.3.1',
    target: 'aarch64-apple-darwin',
    upstream: {
      repository: 'itsflownium/mercury-hermes-rust-rewrite',
      sha: 'cda9167e28368f1bad57dbb8a8d123897c94ff51'
    },
    fork: {
      repository: 'zpyoung/mercury-hermes-rust-rewrite',
      sha: '9e6366c81e766879d4c5f4f8ab57aa712efa6e7c'
    },
    rust: {
      cargo: 'cargo 1.100.1 (3acc79c0c 2026-11-05)',
      rustc: 'rustc 1.100.1 (20ddd0171 2026-11-25)'
    },
    profile: 'release',
    features: ['quirky-managed', 'quirky-native-providers-v1', 'reliquary'],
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
      version: '0.3.1'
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
      name: 'mercury-gateway-0.3.1-darwin-arm64.tar.gz',
      sha256: '3c7c2055ee1fdc99cc3f1c4fd766bd1d1598b8ac13f4369fa9d7cb9b9f12cbc3',
      size: 24801117
    },
    binary: {
      path: 'hermes-gateway',
      sha256: 'e5d3c98a23bd3210bc9f332ac54ec339bba3b90a1236d367d8f5525284154ec5',
      size: 56091280,
      unsignedSha256: '700b38c712ff54c90d298804816898d445fb3217b10c60c48a42c97381c9d266',
      identifier: 'com.zpyoung.quirky.mercury-gateway',
      teamId: '89BDXMGPG6',
      hardenedRuntime: true,
      notarization: {
        submissionId: '36ee3451-622f-4878-a80d-ddf200fca61d',
        status: 'Accepted'
      }
    },
    files: [
      {
        path: 'DIVERGENCES.md',
        sha256: 'd6fc64aa9c975156f718de35739c017eaf14c65db0b6e0e9203b5e5fa92ab039',
        size: 11352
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
        sha256: 'a9742087e537d9808e4ff9c20a02ad0a82567f370240f951e4168f43314bf428',
        size: 7883
      },
      {
        path: 'THIRD-PARTY-NOTICES',
        sha256: 'a7f0bc48bb7dd5eecb54050067985681a9af3db9c012578e8089a427ae3cbc0c',
        size: 3852845
      },
      {
        path: 'hermes-gateway',
        sha256: 'e5d3c98a23bd3210bc9f332ac54ec339bba3b90a1236d367d8f5525284154ec5',
        size: 56091280
      },
      {
        path: 'mercury-build.json',
        sha256: 'ee00f0308159a158d739647a3f599df23450e135507bb5b68fd75fb54ace831f',
        size: 3806
      }
    ],
    buildRecordSha256: 'ee00f0308159a158d739647a3f599df23450e135507bb5b68fd75fb54ace831f',
    rollback: {
      kind: 'release',
      tag: 'quirky-mercury-0.3.0-5c61908b4130',
      version: '0.3.0',
      manifestSha256: '1e39b468dfe393711a4c527221db758fcaf10db87f189c225682d98a755a8dbe',
      archiveSha256: '42cc58c7fcfd6b5d42c1bda0fa965c37d91b052ad976009aeecaef2ee25d1adb'
    },
    provenance: {
      repository: 'zpyoung/quirky',
      sha: '20c852769c3e9f163e22de3911333add60e07524',
      ref: 'refs/heads/avatar-bots-mercury',
      event: 'push',
      workflow:
        'zpyoung/quirky/.github/workflows/mercury-runtime-release.yml@refs/heads/avatar-bots-mercury',
      runId: '49681966463',
      runAttempt: '1',
      unsignedArtifactDigest: 'cd60439ef535be5cee9358e899fde020c3477f754e72ccf7d72fff7a7fcca0dd'
    }
  }
}

export const MERCURY_QUALIFIED_RELEASE: MercuryQualifiedRelease | null =
  parseMercuryQualifiedRelease(QUALIFIED_RELEASE)

/** SHA-256 of the published `mercury-manifest.json` bytes for that release. The parsed manifest
 *  keeps only the fields Quirky reads, so only this digest holds the provenance and notarization
 *  record to what the signing workflow published. */
export const MERCURY_QUALIFIED_MANIFEST_SHA256 =
  'c5b278fcae8806beff4368ba25a1a9c1be6da4c780a4aa77571bb554ed2c971e'
