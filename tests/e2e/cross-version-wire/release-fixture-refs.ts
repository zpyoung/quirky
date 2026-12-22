function tag<const Ref extends string>(ref: Ref, commit: string) {
  return { ref, commit } as const
}

export const upstreamFixture = {
  v1_4_190: tag('v1.4.190', '6e4f817101daa18d82824b69243d9079baa9c416'),
  v1_4_211: tag('v1.4.211', '5534462b50c660888487a2108700d4cf284270db'),
  v1_4_214: tag('v1.4.214', '7468e9cccb35a8494f76dc95a37627121113ee80'),
  v1_4_218: tag('v1.4.218', '75ea50273328d9bd5465170d10a098711d61b5a4'),
  v1_4_219: tag('v1.4.219', 'e705cac04a1db7e7e2184746e912142d34ca838b'),
  v1_4_220: tag('v1.4.220', 'a7927b28ce45cbb044add478d957abe36c99ccd8'),
  v1_4_221: tag('v1.4.221', '9dd8812384db85d0b4ede2d1e37f9d73bdb4ea8c'),
  v1_4_222: tag('v1.4.222', '4bb6f2072b07c1f0664b809551f77754700570e4'),
  v1_4_224: tag('v1.4.224', '2bb20586ebc39d605e16d95f57420e20a16e7485'),
  v1_4_228: tag('v1.4.228', 'd4d37f5d8f14b198f32883897110fbbee15e8ac2')
}

export const forkFixture = {
  v1_4_183_rc_0_zy01: tag('v1.4.183-rc.0.zy01', 'f5d3a61dedeaa6cd498d1f95229b600d20f1df29'),
  v1_4_191_rc_0_zy01: tag('v1.4.191-rc.0.zy01', 'a02ccba6e51d454d5f06bb26e04acd0a7074051f'),
  v1_4_201_rc_0_zy01: tag('v1.4.201-rc.0.zy01', '7582e18f35d0869c4549d99e2dcded3ed8eaadef'),
  v1_4_216_rc_0_zy01: tag('v1.4.216-rc.0.zy01', '0ed5762d3107d0c99a86c69fea24a3bb0b5dfd7f'),
  v1_4_216_rc_0_zy03: tag('v1.4.216-rc.0.zy03', 'd26f40bb27dc32870653d3ea47f60075873a9fcb'),
  v1_4_219_rc_0_zy01: tag('v1.4.219-rc.0.zy01', '0eab447a359fc2b88ae0e11b3229d9dfb20783c6')
}

export const quirkyFixture = {
  reportedTerminalClient: '4cb013c0a9251275fa3d20ea33b45429e07aa6be',
  reportedTerminalHost: '4bb337741c335cfcc428d3b4271023566e2dadb8',
  beforeTerminalSnapshotFix: 'fd9125ea8c7b347cd8b675a4095e31cd3c865d25',
  clearHold: 'b6b4d68cd844c921c7c5191cef72d5adafc0dafa',
  keptCard: '5a56636f6679071d6ec68b851ef7932cd3222560',
  statusOnlyOrchestration: 'aac38d698ff75ac4c8658addab48ef5a83617619',
  beforeQoderSearch: 'b49abdb1f4da6b3d62dfa9ccf3c74dc9e74d291c',
  qoderSearch: 'f97ca2a49d9c711dab54a656a7f8a47ae6c6749c',
  beforeQoderRegistration: '9ab0a18e821880d1c6f26573264c2026f6c6b641',
  writableJournal: '3727100cc9dbcea6201f8a3e506676a3c4b53b18',
  neutralHandle: 'e817b0e23747ffd6f16f2ddefea861950d82a3c0',
  windowOwnedLayout: 'e4540e0dbdd9efa3c21c6f11cfb2185ec103615c'
} as const

// Fetch into a separate ref namespace: legacy tags must never affect baseline selection.
export function legacyReleaseRemoteRef(ref: string): string {
  return `refs/remotes/legacy-releases/${ref}`
}

export const legacyReleaseSources: readonly {
  url: string
  fixtures: Readonly<Record<string, { ref: string; commit: string }>>
}[] = [
  { url: 'https://github.com/stablyai/orca.git', fixtures: upstreamFixture },
  { url: 'https://github.com/zpyoung/orca.git', fixtures: forkFixture }
]
