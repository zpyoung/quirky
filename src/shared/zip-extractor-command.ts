export function getTarProgram(): string {
  return 'tar'
}

/** The destination must already exist; callers extract only checksum-verified archives. */
export function getZipExtractorCommand(
  zipPath: string,
  extractDir: string
): { file: string; args: string[]; label: string } {
  return {
    file: process.env.QUIRKY_UNZIP_BIN || 'unzip',
    args: ['-q', zipPath, '-d', extractDir],
    label: 'unzip'
  }
}
