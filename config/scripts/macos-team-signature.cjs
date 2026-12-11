const { execFileSync } = require('node:child_process')

function assertMacTeamSignatures(teamId, bundlePaths) {
  // codesign reads -R from a file unless its argument starts with '='.
  const requirement = `=anchor apple generic and certificate leaf[subject.OU] = ${JSON.stringify(teamId)}`
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', '-R', requirement, ...bundlePaths], {
    stdio: 'inherit'
  })
}

module.exports = { assertMacTeamSignatures }
