export function resolveCompatibilityCliCommand(): 'quirky' | 'quirky-ide' | 'quirky-dev' {
  const configured = process.env.QUIRKY_CLI_COMMAND
  if (configured === 'quirky' || configured === 'quirky-ide' || configured === 'quirky-dev') {
    return configured
  }
  return process.platform === 'linux' ? 'quirky-ide' : 'quirky'
}

export async function flushOrchestrationStdout(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    process.stdout.write('', (error) => {
      if (error) {
        reject(error)
      } else {
        resolve()
      }
    })
  })
}

export function isDevCliInvocation(): boolean {
  return (
    process.env.QUIRKY_DEV_CLI_INVOCATION === '1' ||
    (process.env.QUIRKY_USER_DATA_PATH?.includes('quirky-dev') ?? false)
  )
}
