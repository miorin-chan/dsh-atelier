# Changelog

All notable changes to `@miorin/dsh-atelier` will be documented in this file.

## 0.1.1 — 2026-12-30

- Align the workspace tabs and session browser with the same Cordis event and connection types.

## 0.1.0 — 2026-12-29

- Initial standalone release extracting workspace tabs, picker, navigation, and shortcut handling
  from `@miorin/dsh-repo-atelier`.
- Export `registerAtelier`, `createReadingStore`, `workspaceScopeId`, and typed options from `@miorin/dsh-atelier`
  to mount one plugin body across a global workspace page and a session right-sidebar tab.
- Provide workspace tab ordering, closing and neighbor selection, a temporary filterable workspace picker,
  explicit round-trip navigation between workspace pages and session sidebars,
  and shortcut registration with independent command bindings.
- Export `createWorkspaceStore` and `createSnapshotCache` from `@miorin/dsh-atelier/cache`
  for bounded in-memory workspace caching, request coalescing, freshness gating, and invalidation.
