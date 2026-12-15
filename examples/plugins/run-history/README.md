# Run History

Inspect live and archived pipeline runs, stage attempts and session costs through the versioned `quirky.pipelines` v1 exports (`runs.list`, `runs.get`, `runs.changes`).

Use Node 24 and a Quirky CLI and host that support API 2. The standalone archive includes the SDK in `sdk/`. If copying this folder from Quirky source, copy `src/packages/plugin-sdk` into `sdk/` first.

```sh
npm install --ignore-scripts
npm test
npm run build
quirky plugin link .
npm run dev
```

Grant both `quirky.pipelines` and `lab.run-history` the target project on the owning host using `QUIRKY_PLUGIN_PROJECT_SCOPES`. Enable the plugin system in Settings → Plugins and review permissions.
