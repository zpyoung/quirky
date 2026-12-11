export const GIT_DIFF_LEGACY_ENCODINGS = ['off', 'gbk', 'big5', 'shift_jis'] as const
export type GitDiffLegacyEncoding = (typeof GIT_DIFF_LEGACY_ENCODINGS)[number]

export function normalizeGitDiffLegacyEncoding(value: unknown): GitDiffLegacyEncoding {
  return value === 'gbk' || value === 'big5' || value === 'shift_jis' ? value : 'off'
}

export function gitDiffLegacyOptions(
  value: unknown
): { legacyDiffEncoding: Exclude<GitDiffLegacyEncoding, 'off'> } | undefined {
  const encoding = normalizeGitDiffLegacyEncoding(value)
  return encoding === 'off' ? undefined : { legacyDiffEncoding: encoding }
}
