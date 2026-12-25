// The producer guide's own two commands, as an agent's shell runs them: print an example to a
// file, then open that file. Shared by every provider stand-in that follows the guide.
const { writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const CLI = resolve(__dirname, '../../../out/cli/index.js')

/** The example a prompt such as "Open the guide form" asks for, or null. */
exports.requestedGuideExample = (prompt) => /Open the guide (choice|form)/.exec(prompt)?.[1] ?? null

/** What the agent says afterwards: the question too, wherever the card can't be answered. */
exports.openGuideExample = async (name, directory, env) => {
  const view = async (...args) => {
    const { code, stdout, stderr } = await require('@quirky/process-host').runProcess({
      program: process.execPath,
      args: [CLI, 'view', ...args],
      cwd: process.cwd(),
      env,
      timeoutMs: 30000
    })
    if (code !== 0) {
      throw new Error(`quirky view ${args[0]} exited ${code}: ${stderr || stdout}`)
    }
    return stdout
  }
  try {
    const example = await view('guide', '--example', name)
    const file = join(directory, `${name}.json`)
    writeFileSync(file, example)
    const { nextSteps } = JSON.parse(await view('open', '--spec', `@${file}`, '--json')).result
    const question = nextSteps ? ` ${JSON.parse(example).interaction.text}` : ''
    return `Opened the guide ${name}.${question}`
  } catch (error) {
    return `The guide failed: ${error.message}`
  }
}
