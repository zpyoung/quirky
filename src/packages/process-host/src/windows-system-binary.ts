import { win32 } from 'node:path'

export function windowsSystem32Binary(
  fileName: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? 'C:\\Windows'
  return win32.join(root, 'System32', fileName)
}

export function windowsPowerShellPath(env: NodeJS.ProcessEnv = process.env): string {
  return windowsSystem32Binary('WindowsPowerShell\\v1.0\\powershell.exe', env)
}
