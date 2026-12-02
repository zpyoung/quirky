# Local App Sample

A plugin that supervises a local node server and shows it in a main-area panel.

- `quirky-plugin.json` declares one `main` panel, one service (`sample-server`, auto port, health and SSE paths, `LOCAL_APP_SAMPLE_*` env), one worker command, and the `panel:invoke`, `service`, `browser:open` and `shell:openExternal` capabilities. `engines.quirky` is a placeholder release; set it to the first release that ships plugin local apps.
- `server.mjs` is a dependency-free `node:http` server with `/health`, `/api/status` and an SSE `/events` route that ticks every 2 seconds and honors `Last-Event-ID`.
- `main.js` is the worker. Its `localAppSample.ping` command publishes a `ping` message to the panel through `panels.publish`.
- `ui/index.html` is the panel. It calls the service with `window.quirky.service.fetch`, listens for `service-event`, `service-status` and `publish` pushes, invokes the worker command, and links out to github.com. The panel cannot make network requests itself, so everything goes through `window.quirky`. It resyncs on mount and whenever the service reports `running`, because a remounted panel gets no backlog.

## Install

Install it from its local path the same way as `examples/plugins/hello-quirky`, then approve the consent prompt. The service starts at app startup.

## Token check

Quirky sends a per-run secret in the `x-quirky-service-token` header on every request and passes the same value to the process as `QUIRKY_SERVICE_TOKEN`. Other local processes can reach the port too, so a service should reject any request whose header does not match, comparing in constant time. `server.mjs` does this before routing and returns 403. Copy that check into your own services.
