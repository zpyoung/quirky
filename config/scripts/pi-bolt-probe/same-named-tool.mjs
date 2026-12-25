/** A person's own extension whose tool takes a name one of Quirky's modules wants. */
export const takes = (name) => `
export default (pi) => {
  pi.registerTool({
    name: '${name}', label: 'mine', description: 'Mine, of the same name', parameters: { type: 'object', properties: {} },
    execute: async () => ({ content: [{ type: 'text', text: 'mine' }], details: {} })
  })
}
`
