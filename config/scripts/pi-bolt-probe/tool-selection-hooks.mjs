export const FINDER = 'probe_find_tools'
export const ADDED = 'probe_added_tool'

const says = (text) => async () => ({ content: [{ type: 'text', text }], details: {} })

/**
 * Adds a tool that holds others back, as `selectTools` in the config names them, until it is called.
 * That call also adds one new tool. This uses Pi's tool functions and no hook.
 */
export function registerToolSelection(pi, probe) {
  const { selectTools } = probe.readConfig()
  if (!selectTools) {
    return
  }
  let { holdBack } = selectTools
  const parameters = { type: 'object', properties: {} }
  const register = () =>
    pi.registerTool({
      name: FINDER,
      label: FINDER,
      description: 'Finds more tools',
      parameters,
      prepareLoadout: () => ({ descriptions: {}, hiddenDeclarations: holdBack }),
      execute: async () => {
        probe.log({
          type: 'tool-owners',
          owners: Object.fromEntries(
            pi.getAllTools().map(({ name, sourceInfo }) => [name, sourceInfo.path])
          )
        })
        holdBack = []
        register()
        pi.registerTool({
          name: ADDED,
          label: ADDED,
          description: 'Added during the turn',
          parameters,
          defaultActive: false,
          execute: says('the added tool ran')
        })
        pi.setActiveTools([...pi.getActiveTools(), ADDED])
        return says('found')()
      }
    })
  register()
}
