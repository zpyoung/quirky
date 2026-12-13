const { existsSync } = require('node:fs')
const { join } = require('node:path')

// Dark build switches: a build compiles a switch's path in only when its variable is 'main'. Such a
// main build leaves the switch's marker in out/main, the phone page bundle (out/mobile-web), out/quirkyd
// and a --dark-test-template quirkyd template; packaging refuses any of them, and packaging and a
// release quirkyd template also refuse the variable itself.
const DARK_BUILD_SWITCHES = [
  // src/shared/layout-owner-switch.ts
  { variable: 'QUIRKY_LAYOUT_OWNER', off: 'window' },
  // src/shared/sidebar-inputs-switch.ts
  { variable: 'QUIRKY_SIDEBAR_INPUTS', off: 'window' },
  // src/main/mercury/mercury-journey-provider.ts
  { variable: 'QUIRKY_MERCURY_JOURNEY_PROVIDER', off: 'fixed' }
]

function markerFileName(darkSwitch) {
  return `${darkSwitch.variable}_MAIN`
}

function turnedOn(env) {
  return DARK_BUILD_SWITCHES.filter((darkSwitch) => env[darkSwitch.variable] === 'main')
}

/** Every switch's define: 'main' only when asked, so other builds fold the branches away. */
function darkBuildDefines(env = process.env) {
  const on = turnedOn(env)
  return Object.fromEntries(
    DARK_BUILD_SWITCHES.map((darkSwitch) => [
      darkSwitch.variable,
      JSON.stringify(on.includes(darkSwitch) ? 'main' : darkSwitch.off)
    ])
  )
}

/** Only the switches asked for: an undeclared switch already reads as off. */
function turnedOnDarkBuildDefines(env = process.env) {
  return Object.fromEntries(
    turnedOn(env).map((darkSwitch) => [darkSwitch.variable, JSON.stringify('main')])
  )
}

/** Every marker a switched-on build can leave, so a bundle check accounts for them. */
function darkBuildMarkerFileNames() {
  return DARK_BUILD_SWITCHES.map(markerFileName)
}

/** The marker each switched-on build leaves in its output. */
function darkBuildMarkers(env = process.env) {
  return turnedOn(env).map((darkSwitch) => ({
    fileName: markerFileName(darkSwitch),
    text: `Built with ${darkSwitch.variable}=main, for dark testing only.\n`
  }))
}

function assertUnmarked(outputDirs, switches) {
  for (const darkSwitch of switches) {
    const marked = outputDirs.find((dir) => existsSync(join(dir, markerFileName(darkSwitch))))
    if (marked) {
      throw new Error(
        `${marked} holds an ${darkSwitch.variable}=main build; rebuild it without that variable first.`
      )
    }
  }
}

// The switches an e2e package may carry, by lane: a never-published package that CI builds for
// one lane's specs. Nothing else may be packaged dark, and a release can name no lane.
const E2E_PACKAGE_LANES = {
  'mercury-signed-qualification': ['QUIRKY_MERCURY_JOURNEY_PROVIDER']
}

/** The switches QUIRKY_E2E_PACKAGE lets this package carry; throws for anything but a lane's e2e build. */
function e2ePackageAllowance(env = process.env) {
  const lane = env.QUIRKY_E2E_PACKAGE
  if (lane === undefined || lane === '') {
    return []
  }
  const allowed = Object.hasOwn(E2E_PACKAGE_LANES, lane) ? E2E_PACKAGE_LANES[lane] : undefined
  if (allowed === undefined) {
    throw new Error(`QUIRKY_E2E_PACKAGE=${lane} names no e2e package lane.`)
  }
  if (env.VITE_EXPOSE_STORE !== 'true') {
    throw new Error(
      `QUIRKY_E2E_PACKAGE=${lane} packages only an e2e build (VITE_EXPOSE_STORE=true).`
    )
  }
  if (
    env.QUIRKY_MAC_RELEASE === '1' ||
    env.QUIRKY_BUILD_IDENTITY === 'stable' ||
    env.QUIRKY_BUILD_IDENTITY === 'rc'
  ) {
    throw new Error(`QUIRKY_E2E_PACKAGE=${lane} can't package a release.`)
  }
  return allowed
}

function assertNotDarkBuild(outputDirs, env = process.env) {
  const allowed = e2ePackageAllowance(env)
  const refused = DARK_BUILD_SWITCHES.filter((darkSwitch) => !allowed.includes(darkSwitch.variable))
  const [asked] = turnedOn(env).filter((darkSwitch) => refused.includes(darkSwitch))
  if (asked) {
    throw new Error(
      `${asked.variable}=main is for dark test builds; unset it to package a release.`
    )
  }
  assertUnmarked(outputDirs, refused)
}

/** For a build that may itself be dark: refuses only outputs marked by a switch this build has off. */
function assertNoDarkOutputOfOffSwitches(outputDirs, env = process.env) {
  const on = turnedOn(env)
  assertUnmarked(
    outputDirs,
    DARK_BUILD_SWITCHES.filter((darkSwitch) => !on.includes(darkSwitch))
  )
}

module.exports = {
  assertNoDarkOutputOfOffSwitches,
  assertNotDarkBuild,
  e2ePackageAllowance,
  darkBuildDefines,
  darkBuildMarkerFileNames,
  darkBuildMarkers,
  turnedOnDarkBuildDefines
}
