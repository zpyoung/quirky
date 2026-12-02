export default function activate(quirky) {
  quirky.commands.register('localAppSample.ping', async () => {
    await quirky.host.call('panels.publish', { topic: 'ping', data: { at: Date.now() } })
    return { ok: true }
  })
}
