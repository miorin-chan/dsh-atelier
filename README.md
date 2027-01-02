# @miorin/dsh-atelier

Build one DSH plugin body for a global workspace page and a session sidebar tab.
See [the design](DESIGN.md) for behavior and [the Chinese guide](README.zh.md) for instructions in Chinese.

## Local development

Use Node.js 22.18 or newer. Build the neighboring `dsh-client-micro-ui` package first for its `lazy-panel`,
`workspace-display`, `workspace-order`, and `workspace-recency` exports.
Run `pnpm install --frozen-lockfile` and `pnpm run check` here.
Link this directory as a development dependency of the plugin and rebuild the plugin after changes.
Bundle the library with the client, keeping React and the JSX runtime external.

## Integration

Call `registerAtelier(ctx, options)` from Client `apply` with the `slots` and `locale` services.
The [typed options](src/types.ts) describe the panel and tab IDs, storage prefix, icon, labels and commands.
Keep identifiers stable. Supply the client chunk loader as `load`, return cleanup from `install`,
and use `renderBody` to mount the same component for each `kind`.
Only the session variant supplies tab information and session hooks.
Resolve IDs again on the Host for every operation.

Use the returned `preference` in the plugin's settings switch and `openWorkspace(id)` for workspace menu actions.
Connect `viewJump` to the body heading.
Supply `handoff` for reading positions and `onRemove` for workspace cleanup.
`createReadingStore(prefix, parse)` supports validated, JSON-serializable positions in session storage.

Import `createSnapshotCache` from `@miorin/dsh-atelier/cache` for a single listing,
or inject `createWorkspaceStore` into a panel that manages multiple resources.
Create one instance per activation and dispose it with the plugin.
Use the Host's canonical directory and data range as the cache key.
Give distinct resources distinct request keys.
Handle `refresh` by revision, use `requestRefresh` for a manual action, and invalidate affected entries after writes.

The [version control adapter](../../plugins/dsh-repo-atelier/src/client/index.tsx)
and [context records adapter](../../plugins/dsh-file-based-context-continuation/src/client/index.tsx)
demonstrate both approaches.
