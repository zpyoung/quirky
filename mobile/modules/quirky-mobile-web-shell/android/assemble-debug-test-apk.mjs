import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

const MAX_FAILURE_LOG = 128 * 1024
const MAVEN_HTTP_FAILURE =
  /^Could not (?:GET|HEAD) 'https:\/\/(?:repo\.maven\.apache\.org\/maven2|maven-central\.storage-download\.googleapis\.com\/maven2|plugins\.gradle\.org\/m2|dl\.google\.com\/dl\/android\/maven2|maven\.google\.com)\/[^']+'\. Received status code (?:429|502|503|504) from server:/

export function isTransientGradleDownloadFailure(output) {
  const failures = output.split(/^\* What went wrong:\s*$/m).slice(1)
  return (
    failures.length > 0 &&
    failures.every((failure) => {
      const [reason] = failure.split(/^\* /m, 1)
      if (!/^[ \t]*(?:> )?Could not (?:resolve|download) /m.test(reason)) {
        return false
      }
      const causes = [...reason.matchAll(/^([ \t]*)> (.+)$/gm)]
      // A mixed failure is not a download failure, even if one nested cause is a 429.
      return (
        causes.length > 0 &&
        causes.every(
          ([, indent, message], index) =>
            (causes[index + 1]?.[1].length ?? 0) > indent.length || MAVEN_HTTP_FAILURE.test(message)
        )
      )
    })
  )
}

function assemble() {
  return new Promise((resolve, reject) => {
    const gradle = spawn(
      './gradlew',
      [
        ':quirky-mobile-web-shell:assembleDebugAndroidTest',
        '-PreactNativeArchitectures=x86_64',
        '--init-script',
        '../scripts/maven-central-mirror.gradle',
        '--console=plain'
      ],
      { stdio: ['inherit', 'inherit', 'pipe'] }
    )
    let log = ''
    let truncated = false
    gradle.stderr.setEncoding('utf8').on('data', (chunk) => {
      process.stderr.write(chunk)
      if (truncated) {
        return
      }
      if (log.length + chunk.length > MAX_FAILURE_LOG) {
        truncated = true
        log = ''
      } else {
        log += chunk
      }
    })
    gradle.on('error', reject)
    gradle.on('close', (code) => resolve({ code, log }))
  })
}

if (import.meta.main) {
  let result = await assemble()
  if (result.code && isTransientGradleDownloadFailure(result.log)) {
    console.warn('::warning::Transient Maven download failure; retrying APK assembly once.')
    await delay(10_000)
    result = await assemble()
  }
  process.exitCode = result.code ?? 1
}
