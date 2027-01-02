# Agent Guidelines

`@miorin/dsh-atelier` is a build-time library shared by independent DSH plugins.
Read [DESIGN.md](DESIGN.md) for the behavior and [README.md](README.md) for the integration contract.
Keep DSH imports type-only, React external, and the `./cache` entry independent of the host, React and the DOM.
Each registration owns its resources.
Avoid process-wide registries and module-level listeners.

Use `pnpm install --frozen-lockfile`, `pnpm run check` and `pnpm pack --dry-run`.
Rebuild the consuming plugins after changing the emitted modules and check them together in a disposable profile.
Run `python3 docs/scripts/reflow md <path>` on Markdown changes.
