import { describe, expect, it } from 'vitest'
import { isTransientGradleDownloadFailure } from '../../mobile/modules/quirky-mobile-web-shell/android/assemble-debug-test-apk.mjs'

function mavenFailure(status = 429) {
  return `* What went wrong:
Execution failed for task ':quirky-mobile-web-shell:compileDebugKotlin'.
> Could not resolve all files for configuration ':quirky-mobile-web-shell:debugCompileClasspath'.
   > Could not resolve org.jetbrains.kotlin:kotlin-stdlib:2.1.20.
      > Could not get resource 'https://repo.maven.apache.org/maven2/org/jetbrains/kotlin/kotlin-stdlib/2.1.20/kotlin-stdlib-2.1.20.pom'.
         > Could not HEAD 'https://repo.maven.apache.org/maven2/org/jetbrains/kotlin/kotlin-stdlib/2.1.20/kotlin-stdlib-2.1.20.pom'. Received status code ${status} from server: Maven failure`
}

const compilerFailure = `* What went wrong:
Execution failed for task ':quirky-mobile-web-shell:compileDebugKotlin'.
> Compilation error. See log for more details.`

const trySection = '\n\n* Try:\n> Run with --stacktrace option to get the stack trace.\n'

describe('Android APK dependency retry classification', () => {
  it('recognizes throttling in the failed dependency resolution', () => {
    expect(isTransientGradleDownloadFailure(`${mavenFailure()}${trySection}`)).toBe(true)
  })

  it('recognizes a transient outage on the Google-hosted mirror', () => {
    const mirrored = mavenFailure(503).replaceAll(
      'repo.maven.apache.org',
      'maven-central.storage-download.googleapis.com'
    )
    expect(isTransientGradleDownloadFailure(mirrored)).toBe(true)
  })

  it.each([401, 403, 404])('does not retry HTTP %i', (status) => {
    expect(isTransientGradleDownloadFailure(`${mavenFailure(status)}${trySection}`)).toBe(false)
  })

  it('does not retry when the dependency failure also contains a permanent cause', () => {
    expect(
      isTransientGradleDownloadFailure(
        `${mavenFailure()}\n   > Could not find org.example:missing:1.0.${trySection}`
      )
    ).toBe(false)
  })

  it('does not retry a compiler error alongside a Maven failure', () => {
    expect(
      isTransientGradleDownloadFailure(`${mavenFailure()}${trySection}\n${compilerFailure}`)
    ).toBe(false)
  })

  it('does not treat an incidental throttling message as the cause', () => {
    const warning = mavenFailure().split('\n').at(-1)
    expect(isTransientGradleDownloadFailure(`${warning}\n\n${compilerFailure}`)).toBe(false)
  })
})
