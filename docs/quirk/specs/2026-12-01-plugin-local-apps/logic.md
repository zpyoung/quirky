# Plugin API for local web apps

**Status:** Approved. Tech spec: authored ([tech.md](tech.md)).

Quirky plugins can host an interactive local web app: a full-width workspace tab backed by a long-running service that Quirky supervises. The first consumer is Daily Work Hub, which today needs a separate terminal daemon and a browser tab on `http://127.0.0.1:4892/`. This spec covers all five gaps from the request and ships them in three releases.

## Conceptual model

A plugin that hosts a local web app has three parts, and Quirky owns the edges between them.

- **Main-area panel.** The plugin's HTML, mounted as a workspace tab (`location: "main"`) instead of in the right sidebar. It is still one sandboxed file with `connect-src 'none'`, so it never touches the network itself.
- **Service.** A long-running process declared in `contributes.services`. Quirky starts it, gives it env, watches its health, restarts it, and stops it. It can be any command.
- **Host proxy.** The only path between panel and service. A panel calls `service.fetch`. The host (on whatever machine runs the service, the local desktop or a `quirky serve` host) makes the HTTP request to `127.0.0.1:<port>` and returns the result. Events the service streams on its SSE route come back as pushes to every open panel of that plugin.

The existing lazy worker stays as it is. Panels gain the ability to call its commands and receive its pushes, so a plugin without a service can still build an interactive panel.

For Daily Work Hub, the Hono server and poller become the service with two additions: a token check and an SSE route. The React UI keeps its `fetch('/api/...')` calls behind a small shim that routes them through `service.fetch`.

## The plugin author's contract

Everything is additive under `pluginApi: 1`. A plugin that uses any of it sets `engines.quirky` to the first release that ships it.

```json
"engines": { "quirky": ">=2026.1215.0" },
"capabilities": [
  { "kind": "panel:invoke" }, { "kind": "service" },
  { "kind": "browser:open" }, { "kind": "shell:openExternal" }
],
"contributes": {
  "panels": [{ "id": "hub", "title": "Daily Work Hub", "icon": "layout-dashboard",
               "entry": "ui/index.html", "location": "main" }],
  "services": [{
    "id": "hub-server", "command": "node", "args": ["dist/server.js"],
    "port": 4892, "start": "startup",
    "health": { "path": "/health" }, "events": { "path": "/events" },
    "env": ["ATLASSIAN_API_TOKEN", "ATLASSIAN_EMAIL", "ATLASSIAN_SITE", "HUB_*"]
  }]
}
```

The version in `engines` is illustrative.

- `location` defaults to `"sidebar"`, which is today's behavior.
- `port` is a fixed number or `"auto"`. With `"auto"`, Quirky picks a free port and passes it as `PORT`.
- `start` is `"startup"` or `"panelOpen"`.
- `health` and `events` are optional.
- `env` lists exact names or `PREFIX_*` patterns. A prefix must be at least 3 characters, and a bare `*` is rejected.
- The panel entry stays one HTML file, capped at 10 MiB, so it relays over a remote connection unchanged. Vite apps build with a single-file plugin.
- Inside the panel, the shell exposes:
  - `quirky.service.fetch(serviceId, path, init)`, which returns `{status, headers, body}`;
  - `quirky.commands.invoke(id, args)`;
  - `quirky.on('service-event' | 'service-status' | 'publish', handler)`;
  - the existing actions.
- The service receives `QUIRKY_SERVICE_TOKEN` and should reject any request without a matching `X-Quirky-Service-Token` header. The sample plugin ships a one-line middleware for this.

### Host API additions

| Method                                               | Callable from | Capability           |
| ---------------------------------------------------- | ------------- | -------------------- |
| `commands.invoke(id, args)`                          | panel         | `panel:invoke`       |
| `panels.publish(topic, data)`                        | worker        | `panel:invoke`       |
| `panels.open(panelId)`                               | panel, worker | `panel:invoke`       |
| `service.fetch(serviceId, path, init)`               | panel, worker | `service`            |
| `browser.openTab(url, {activate})` returns `{tabId}` | panel, worker | `browser:open`       |
| `browser.focusTab(tabId)`                            | panel, worker | `browser:open`       |
| `shell.openExternal(url)`                            | panel, worker | `shell:openExternal` |

A panel or worker can only reach its own plugin's commands, panels and services.

## Data flow

**Request.** A panel calls `service.fetch('hub-server', '/api/focus')`.

1. The renderer bridge checks the size and rate budget.
2. The call goes to the main process of the host that runs `PluginService`. A `quirky serve` host exposes the same calls over RPC, but no client renders a remote host's plugin panels yet (see Scope).
3. The host proxy checks three things: the plugin owns `hub-server`, the service is running, and the path starts with `/`.
4. The proxy sends the HTTP request to `127.0.0.1:4892`, with `Host: 127.0.0.1:4892` and the token header.
5. The response body, at most 1 MiB, comes back the same way.

Each request has a 30 s deadline. When it expires, the call fails with `service_timeout` and the upstream request is aborted.

**Pushes.** While a service is running and declares `events.path`, the host holds one SSE connection to it and reconnects with `Last-Event-ID`. The host sends three kinds of push to every open panel of that plugin:

- Each service event goes out as `service-event {event, data, id}`, batched per animation frame.
- Each lifecycle change goes out as `service-status {serviceId, state}`, where the state is one of `starting`, `running`, `restarting`, `failed` or `stopped`.
- A worker's `panels.publish(topic, data)` arrives as `publish {topic, data}`.

**Typed failures** a panel can receive: `service_unavailable`, `service_timeout`, `payload_too_large`, `rate_limited` (with `retryAfterMs`), `url_not_allowed`, `consent_required`.

```mermaid
sequenceDiagram
  participant P as Panel (main tab)
  participant H as Host proxy
  participant S as Service :4892
  P->>H: service.fetch(hub-server, /api/focus)
  H->>S: GET /api/focus + token
  S-->>H: 200 JSON
  H-->>P: {status, headers, body}
  S--)H: SSE event: items-updated
  H--)P: service-event (all open panels)
```

## Key decisions and rationale

- **The host proxies HTTP rather than letting panels fetch localhost.** A panel loading `127.0.0.1` directly would reach the viewer's machine instead of the host running the service, which blocks a later remote client. The proxy also sets `Host` and a per-launch token. That closes the DNS-rebinding hole behind the MCP Inspector and Vite advisories, and the panel CSP stays `connect-src 'none'`.
- **The service is a separate supervised process, not a persistent worker.** The service may be any command, while workers speak Quirky's IPC protocol, fill one of 5 worker slots, and live under a 30 s invoke timeout. HTTP also stays HTTP, so the hub's routes need no per-endpoint wrapping.
- **There is one capability per feature.** Users can see which parts a plugin actually uses, and adding one later re-prompts for that change alone.
- **Env comes from the login shell, and plugin secrets override it.** Values already in `~/.zshrc` work as they are, and users without a shell setup can enter them in Quirky.
- **Restarts never stop for good.** Backoff caps at 5 minutes, so a service that died when Wi-Fi dropped comes back without a click.
- **The service dies with Quirky, and leftovers are swept on the next launch.** No orphan can hold the port. This is the most common sidecar failure in the research.
- **The panel entry stays a single HTML file.** The host already serves it over RPC (`plugins.readPanelEntry`), so a future remote client can load it, and a 10 MiB cap fits a single-file Vite build.

## Behavior and scenarios

1. **SC-1 Opening a main-area panel**
   - **Given** Daily Work Hub is enabled and approved, and declares panel `hub` with `location: "main"`
   - **When** the user clicks its activity-bar item, or runs "Daily Work Hub: Open" from the command palette
   - **Then** the panel opens as a tab in the current workspace's tab group, or the existing one is focused if it's already open there. The tab is restored when the workspace is restored. Folder workspaces and git worktrees behave the same.
   - **Data before:** workspace "quirky-plugin-update" tabs: zsh, plugin-host-api.ts; workspace "daily-work-app" tabs: zsh
   - **Walkthrough:**
     1. The user clicks the hub's activity-bar item in "quirky-plugin-update"
     2. The user clicks it again
     3. The user switches to "daily-work-app" and clicks it
   - **Data after:** "quirky-plugin-update": ✓ zsh, plugin-host-api.ts, Daily Work Hub (focused once, not duplicated); "daily-work-app": ✓ zsh, Daily Work Hub; **Service hub-server**: one instance shared by both tabs

2. **SC-2 Panel reads from its service**
   - **Given** `hub-server` is running on port 4892
   - **When** the panel calls `service.fetch('hub-server', '/api/focus')`
   - **Then** the host sends the request to `127.0.0.1:4892` with the token header and returns status, headers and body to the panel within the 30 s deadline
   - **Data before:** **Service hub-server**: running, port 4892, token t-81f2*
   - **Walkthrough:**
     1. The panel calls `service.fetch('hub-server', '/api/focus')`
     2. The host sends GET /api/focus with Host 127.0.0.1:4892 and X-Quirky-Service-Token t-81f2*
   - **Data after:** The panel receives ✓ status 200, body with 3 focus items*

3. **SC-3 Service events reach every open panel**
   - **Given** `hub-server` declares `events.path: "/events"`, and the hub is open in two workspace tabs
   - **When** the service emits an SSE event `items-updated`
   - **Then** both tabs receive one `service-event` push with the event name, data and id, and the push does not count against the panel rate limit

4. **SC-4 Service crashes repeatedly**
   - **Given** `hub-server` exits with code 1 on every start
   - **When** Quirky supervises it
   - **Then** restarts happen after 1 s, 5 s and 30 s, then every 5 minutes, without end. After 3 consecutive failures, the main tab and the settings row show the error state with the last stderr lines and Restart now. Ten minutes of healthy running resets the count.
   - **Data before:** **Service hub-server**: crash count 0
   - **Walkthrough:**
     1. The service exits; Quirky restarts it after 1 s, and the count is 1
     2. It exits again; Quirky restarts it after 5 s, and the count is 2
     3. It exits again; Quirky schedules a restart in 30 s, the count is 3, and the error state appears
     4. Later failures restart every 5 minutes
   - **Data after:** **Service hub-server**: ✓ state failed, count 3, next retry in 5 min, Restart now visible
   - **Screen states:**

     | Element                      | Shown                                                             |
     | ---------------------------- | ----------------------------------------------------------------- |
     | Status strip in the main tab | ✓ "Service hub-server crashed 3 times. Next retry in 4:12."       |
     | Restart now button           | ✓ visible                                                         |
     | Last stderr lines            | ✓ visible                                                         |
     | Plugin HTML                  | ✓ stays mounted; `service.fetch` fails with `service_unavailable` |

5. **SC-5 Service hangs while still alive**
   - **Given** `hub-server` declares `health.path: "/health"` and its event loop is blocked
   - **When** three health polls in a row (every 30 s, 5 s timeout each) get no 2xx
   - **Then** Quirky treats it as a crash: SIGTERM to the process group, SIGKILL after 3 s, then a restart under the SC-4 backoff

6. **SC-6 Fixed port already taken**
   - **Given** `hub-server` declares `port: 4892`, and an old terminal-launched hub already listens there
   - **When** Quirky starts the service
   - **Then** the start fails fast with "port 4892 in use by node (pid 51234*)" in the error state, and it counts as a crash under SC-4

7. **SC-7 Quirky is force-quit**
   - **Given** `hub-server` is running
   - **When** Quirky is killed with SIGKILL
   - **Then** the service exits within about a second. On the next launch, Quirky kills any recorded service pid that is still alive and whose command matches exactly, before starting services again.

8. **SC-8 Env resolution with a secret override**
   - **Given** the service declares `ATLASSIAN_API_TOKEN`, `ATLASSIAN_SITE` and `HUB_*`
   - **When** Quirky starts it
   - **Then** each declared name and each `HUB_` match comes from the captured login-shell env, a plugin secret with the same name replaces the shell value, and undeclared variables are not passed
   - **Data before:** login shell: ATLASSIAN_API_TOKEN=shell-tok*, ATLASSIAN_SITE=acme*, HUB_POLL_SECONDS=60*, GITHUB_TOKEN=gh-tok*; plugin secret: ATLASSIAN_API_TOKEN=secret-tok*
   - **Walkthrough:**
     1. Quirky resolves the declared names against the login-shell env
     2. Quirky applies the plugin secret override
     3. Quirky adds QUIRKY_SERVICE_TOKEN and QUIRKY_PLUGIN_DATA_DIR
   - **Data after:** **Service env**: ✓ ATLASSIAN_API_TOKEN=secret-tok*; ✓ ATLASSIAN_SITE=acme*; ✓ HUB_POLL_SECONDS=60*; ✗ GITHUB_TOKEN not passed

9. **SC-9 Consent changes**
   - **Given** Daily Work Hub is approved
   - **When** (a) an update adds `GITHUB_TOKEN` to the service's `env`; (b) fnm upgrades Node so `node` resolves to a new path
   - **Then** (a) the plugin goes back to needing approval, and the consent dialog highlights only the new env name; (b) nothing re-prompts, because the fingerprint covers capabilities and each service's command, args and env names, but not the resolved path

10. **SC-10 Opening links**
    - **Given** the plugin holds `shell:openExternal`
    - **When** (a) the panel's `<a href="https://acme.atlassian.net/browse/PRO-412">` is clicked; (b) the worker calls `shell.openExternal('file:///Users/z/Downloads/report.pdf')`; (c) it calls `shell.openExternal('file:///Users/z/bin/deploy.command')`; (d) it calls it with an `ssh:` URL
    - **Then** (a) ✓ the link opens in the default browser; (b) ✓ the PDF opens in its default app; (c) ✗ refused with `url_not_allowed`, because the file resolves to a script; (d) ✗ refused with `url_not_allowed`. A symlink pointing to an executable or app bundle is refused the same way.

11. **SC-11 Panel goes over the rate limit**
    - **Given** a plugin's panels together have made 120 calls in the last 10 s
    - **When** one of them makes another call
    - **Then** it fails at once with `rate_limited` and `retryAfterMs`. Nothing is queued, and pushes keep arriving.

12. **SC-12 Response too large**
    - **Given** a service endpoint returns a 1.4 MiB body
    - **When** the panel fetches it
    - **Then** the call fails with `payload_too_large`, and the panel receives no partial body

13. **SC-13 Service on a `quirky serve` host**
    - **Given** a client paired with a `quirky serve` host that has Daily Work Hub enabled
    - **When** the user opens the hub tab and clicks a Jira link, and the worker calls `shell.openExternal` with a `file:` URL
    - **Then** the service runs on the serve host with that host's env, and the host exposes `service.fetch`, the push subscription and panel entries over RPC. No client renders the hub tab yet, so the user sees nothing new on the client until remote plugin rendering ships (deferred). A `shell.openExternal` call with a `file:` URL from a worker on a headless serve host is refused with `url_not_allowed`.

14. **SC-14 Older Quirky**
    - **Given** a plugin with `engines.quirky: ">=2026.1215.0"*`
    - **When** (a) it is installed on Quirky 2026.1129.1; (b) a newer client is paired with a serve host running 2026.1129.1
    - **Then** (a) 2026.1129.1 shipped before this change, so it shows its existing invalid-manifest error. From this release on, discovery checks `engines.quirky` before the strict schema, so a plugin built for a later release shows "Requires Quirky X" here and on every newer host; (b) out of scope until remote plugin rendering ships, because no client shows a remote host's plugin tabs

15. **SC-15 Service starts on panel open**
    - **Given** a service declares `start: "panelOpen"`
    - **When** Quirky launches, and later the user opens one of the plugin's panels
    - **Then** nothing runs at launch. The service starts on the first panel mount, panels receive `service-status: starting` and then `running`, and the service keeps running until the plugin is disabled or Quirky quits.

16. **SC-16 Plugin disabled while its tab is open**
    - **Given** the hub tab is open and `hub-server` is running
    - **When** the user disables the plugin
    - **Then** the service stops (SIGTERM to the process group, SIGKILL after 3 s), and panels receive `service-status: stopped`. The tab stays open and shows a "Daily Work Hub is disabled" placeholder with an Enable button, the same keep-it-visible rule as the host-update placeholder. Enabling the plugin again remounts the panel.

17. **SC-17 Panel and worker talk without a service**
    - **Given** a plugin with a worker command `refresh` and no service
    - **When** its panel calls `commands.invoke('refresh')`, and the worker later calls `panels.publish('counts', {open: 4})`
    - **Then** the worker starts if needed and returns the command result to the panel, and every open panel of that plugin receives `publish {topic: "counts", data: {open: 4}}`

## Screens

The signed-off mock is [mock/mock.html](mock/mock.html), and its inventory is [mock/screens.md](mock/screens.md). Execution rebuilds these screens in the app's stack, not from the mock's code.

| Screen              | State         | Acceptance                                                                                                                                 |
| ------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Plugin main tab     | default       | Plugin HTML fills the workspace tab, and no status strip shows while the service is healthy. Matches mock.                                 |
| Plugin main tab     | starting      | A status strip names the service and what it's waiting for. Matches mock.                                                                  |
| Plugin main tab     | service-error | A status strip shows the crash count, the next retry and Restart now, with the last stderr lines below. Matches mock.                      |
| Plugin main tab     | host-update   | A placeholder names the required and actual host versions. Matches mock.                                                                   |
| Opening the tab     | default       | The activity-bar item and the palette entry open or focus the workspace tab. Matches mock.                                                 |
| Consent dialog      | default       | One line per new capability, the resolved service command, and env names with pattern matches. Matches mock.                               |
| Consent dialog      | reconsent     | Only the changed capability is under "New", and the rest are under "Already allowed". Matches mock.                                        |
| Plugin settings row | default       | A service status badge, an env list with the source of each value, a secret override field, and Restart service in the menu. Matches mock. |
| Plugin settings row | service-error | A failing badge with the next retry, and service logs with the backoff history. Matches mock.                                              |

## Scope and non-goals

The three releases each work on their own:

1. **Main-area panels and panel-worker messaging.** `location: "main"`, activity-bar and palette entries that open or focus the workspace tab, `commands.invoke`, `panels.publish`, `panels.open`, and the new bridge limits.
2. **Services.** `contributes.services` with supervision, env passthrough, secret override, `service.fetch`, SSE pushes, the settings row, and the error states.
3. **Links.** `browser.openTab` and `browser.focusTab`, `shell.openExternal`, and link routing in panel HTML.

**Done when** Daily Work Hub runs fully inside Quirky: every view is in a main tab, the poller runs under Quirky's lifecycle, links open, and there's no terminal daemon or browser tab. An in-repo sample plugin also exercises every new API.

**Not in scope:**

- Mobile rendering of plugin UI. The mobile app renders no plugin UI today. This gets a deferred ledger entry.
- A desktop client rendering a paired `quirky serve` host's plugin panels. No client does this today for any plugin panel. This gets a deferred ledger entry.
- A scoped `net:fetch` to arbitrary hosts.
- Streamed response bodies through `service.fetch`. SSE pushes cover streaming.
- Per-workspace service instances. There is one instance per plugin per host.
- Windows and Linux.

## Open questions

- **Status strip:** the main tab's service status strip has no existing component.
- **Host-update placeholder:** no existing component.
- **Consent env row:** env names with pattern matches have no existing consent-row variant.
- **Settings env list:** the per-variable source list in the settings row has no existing component.

## Decisions Locked

**Scope and audience**

- One design covers all five gaps, shipped as three releases.
- The API is public for any trusted plugin author, and Daily Work Hub is the first consumer.
- Success means Daily Work Hub runs fully inside Quirky, plus an in-repo sample plugin that exercises each API.

**Authentication**

- Each new feature gets its own capability on the existing consent screen.
- Env values come by named passthrough from the captured login-shell env, and a plugin secret with the same name overrides them.
- Env names are exact names or `PREFIX_*` patterns. A prefix must be at least 3 characters, and a bare `*` is rejected.
- `shell.openExternal` opens any http or https URL, plus `file:`.
- `file:` is refused when the target, after symlinks resolve, is an executable, script or app bundle.

**Rate limiting**

- Workers and services push updates to panels, and panels call RPC for reads and actions.
- Own-plugin traffic is capped at 1 MiB per message, and host actions keep their current limits.
- A call over the limit fails fast with `rate_limited` and `retryAfterMs`. The limit is 120 calls per 10 s per plugin, and pushes are exempt.

**Retry policy**

- The manifest chooses whether the service starts at startup or on first panel open.
- Restarts back off at 1 s, 5 s and 30 s, then every 5 minutes, without end. The error badge and Restart appear after 3 consecutive failures, and 10 minutes of healthy running resets the count.
- Health means the process is alive plus an optional HTTP health path, polled every 30 s. Three consecutive failures count as a crash.
- The service exits when Quirky dies, and the next launch sweeps recorded pids.

**Versioning**

- Plugins gate on `engines.quirky`. From this release on, discovery checks it before the strict schema, so later additions show "Requires Quirky X". `pluginApi` stays 1, and all changes are additive. (Amended 2026-12-02.)
- The host side is remote-ready: the service and its env live on the host that runs `PluginService`, and its RPC methods ship. A client rendering a remote host's plugin tabs is deferred. (Amended 2026-12-02.)
- A newer client paired with an older host shows an "update the host" placeholder.
- Mobile is out of scope, with a deferred ledger entry.

**Primary behavior**

- The main tab is a workspace tab, like a browser tab.
- A service can run any command and args, resolved on the login-shell PATH.

**Approach and UX**

- The approach is a managed service with a host-proxied `service.fetch` and SSE pushes, and panels can also call their own worker's commands.
- The UX review was signed off at mock v1 with no pins.
- SC-16 was left open at sign-off. It takes the recommended default (the tab stays, with a disabled placeholder and an Enable button), which matches the earlier choice to show a placeholder rather than hide. Status: assumed, fast-tracked.

## Industry Insights

- Localhost servers reachable from a browser are the top risk. MCP Inspector (CVE-2025-49596) and Vite (GHSA-vg6x-rcgg-rjx6) were both exploitable through DNS rebinding until they validated `Host` and added a session token. [Oligo](https://www.oligo.security/blog/critical-rce-vulnerability-in-anthropic-mcp-inspector-cve-2025-49596), [Vite advisory](https://github.com/advisories/GHSA-vg6x-rcgg-rjx6), [MCP transports spec](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)
- Home Assistant add-on ingress is the closest production precedent for a host-owned proxy to a supervised HTTP service. It offers a watchdog URL (any status below 300 counts as healthy) and lets the host pick the port (`ingress_port: 0`). [Ingress guide](https://contributors.home-assistant.io/apps/guides/ingress/), [Config reference](https://contributors.home-assistant.io/apps/reference/configuration/)
- Docker extensions keep HTTP verbs but route them over a host channel, and steer away from host ports to avoid collisions. Docker also drops the middle tier between UI and backend. [Backend tutorial](https://docs.docker.com/extensions/extensions-sdk/build/backend-extension-tutorial/), [Architecture](https://docs.docker.com/extensions/extensions-sdk/architecture/)
- VS Code calls localhost from webviews a fallback that "complicates your extension significantly", and remote tunnels break it. [Remote extensions guide](https://code.visualstudio.com/api/advanced-topics/remote-extensions)
- Orphaned sidecars holding ports after a crash or force-quit are the most common failure. On macOS, the documented fix is a stdin-EOF lifeline plus a process-group kill and an exact-match sweep on the next launch. Polling `getppid` and kqueue both have pitfalls. [casys.ai](https://casys.ai/blog/the-pipe-is-the-parent-death-signal), [Auralis #6720](https://github.com/matiaszanolli/Auralis/issues/6720)
- Fetch shims over postMessage lose streaming and cancellation, and missing deadlines wedged one extension until a host restart. Every proxied call needs a deadline and abort. [opencode-vscode proxyFetch](https://cdn.jsdelivr.net/npm/opencode-vscode@0.1.2/src/webview/utils/proxyFetch.ts), [OpenChamber #788](https://github.com/developing-today/openchamber/issues/788)
- Batching pushes on a 16 ms flush cut message-processing time about 4x in a 60,000-event burst. [agent-lens #656](https://github.com/j0hn-42/agent-lens/issues/656)
- `shell.openExternal` with unvalidated URLs leads to code execution through custom schemes and `file:` targets. Allowlist schemes and refuse executables. [Electron security checklist](https://www.electronjs.org/docs/latest/tutorial/security), [Electerm CVE-2026-43941](https://advisories.gitlab.com/npm/electerm/CVE-2026-43941/)
- Structured-clone cost stays small up to about 100 KiB and grows linearly after that, so 1 MiB is a reasonable per-message ceiling on a Mac. [surma.dev](https://surma.dev/things/is-postmessage-slow/)

## Deferred Ideas

None came up during discussion. These build-only questions go to the tech spec:

- [tech-spec] The parent-death mechanism for arbitrary commands, such as a small helper that watches a stdin lifeline and kills the process group.
- [tech-spec] Where pid records live for the next-launch sweep, and how an exact match is defined.
- [tech-spec] Adding a plugin variant to `TabContentType`, and how a main-area panel session binds to a workspace tab.
- [tech-spec] SSE parsing, reconnect backoff and per-frame batching in the host proxy.
- [tech-spec] How the proxy and supervisor run under `quirky serve`, and how relay errors map to the typed failures.
- [tech-spec] How services, commands, args and env names are encoded in the consent fingerprint.
- [tech-spec] Bridge budget changes: separate own-plugin and host-action lanes in both the renderer and main.
- [tech-spec] Where the token-check middleware for the sample plugin ships.

## Glossary

- **Main-area panel:** a plugin panel with `location: "main"`, shown as a workspace tab.
- **Service:** a supervised, manifest-declared process.
- **Host proxy:** Quirky's request path from a panel to its own plugin's service.
- **Push:** a host-to-panel message: a service event, a status change, or a worker publish.
- **Sweep:** killing recorded service pids left over from a crashed Quirky.
- **Service token:** a per-launch secret Quirky gives the service and sends on every proxied request.

## Status & amendments

**Status:** Approved

**Amendments:**

- 2026-12-02. Remote: no client renders a remote host's plugin panels today, so the host side ships remote-ready and client rendering is deferred to a ledger entry. Changes SC-13, SC-14(b), the data flow and the Versioning decisions. Found by the tech-spec review; owner chose this option.
- 2026-12-02. Old hosts: 2026.1129.1 parses the strict schema before the engines check, so it shows invalid manifest. This release reorders discovery so later additions show "Requires Quirky X". Changes SC-14(a).
- 2026-12-02. Stop grace: services reuse Quirky's existing parent-death supervisor, which caps the SIGTERM grace at 3 s. SIGKILL comes after 3 s, not 5 s. Changes SC-5, SC-16 and the lifecycle design.

Approved 2026-12-01 in the brainstorm companion.
