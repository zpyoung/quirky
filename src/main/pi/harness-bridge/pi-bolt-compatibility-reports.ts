// The probe reports Quirky was released with. A build that isn't here was never tested.

import linuxX64V150 from '../../../../config/scripts/pi-bolt-probe/results/1.5.0-linux-x64.json'
import linuxX64V160 from '../../../../config/scripts/pi-bolt-probe/results/1.6.0-linux-x64.json'
import linuxX64V172 from '../../../../config/scripts/pi-bolt-probe/results/1.7.2-linux-x64.json'
import darwinArm64V150 from '../../../../config/scripts/pi-bolt-probe/results/1.5.0-darwin-arm64.json'
import darwinArm64V160 from '../../../../config/scripts/pi-bolt-probe/results/1.6.0-darwin-arm64.json'
import darwinArm64V172 from '../../../../config/scripts/pi-bolt-probe/results/1.7.2-darwin-arm64.json'
import { PiBoltCompatibilityReportSchema } from '../../../shared/pi-bolt-harness-compatibility'

export type PiBoltCompatibilityReport = ReturnType<typeof PiBoltCompatibilityReportSchema.parse>

export const PI_BOLT_COMPATIBILITY_REPORTS: readonly PiBoltCompatibilityReport[] = [
  linuxX64V150,
  linuxX64V160,
  linuxX64V172,
  darwinArm64V150,
  darwinArm64V160,
  darwinArm64V172
].map((report) => PiBoltCompatibilityReportSchema.parse(report))
