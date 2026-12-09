import { join } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../shared/absolute-dir-override'

function expandLeadingHome(value: string, home: string): string {
  return value === '~' ? home : value.startsWith('~/') ? join(home, value.slice(2)) : value
}

/** Global dir of published Qwen (0.29.x), which reads only QWEN_HOME; hooks live here. */
export function qwenHomeConfigDir(env: Record<string, string | undefined>, home: string): string {
  const override = env.QWEN_HOME?.trim()
  return override
    ? resolveAbsoluteDirOverride(expandLeadingHome(override, home), join(home, '.qwen'))
    : join(home, '.qwen')
}
