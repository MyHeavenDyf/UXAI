## Debugging

- NEVER try to restart the app, or the server process, EVER.

## Local Dev

- `opencode dev web` proxies `https://app.opencode.ai`, so local UI/CSS changes will not show there.
- For local UI changes, run the backend and app dev servers separately.
- Backend (from `packages/opencode`): `bun run --conditions=browser ./src/index.ts serve --port 4096`
- App (from `packages/app`): `bun dev -- --port 4444`
- Open `http://localhost:4444` to verify UI changes (it targets the backend at `http://localhost:4096`).

## Testing

- Use the repo-pinned bun version (`packageManager` in the root package.json, currently 1.3.13) — run via `bunx --bun bun@1.3.13 test --preload ./happydom.ts ./octoapp` from this directory (octoapp tests are not under ./src, pass ./octoapp explicitly).
- Do NOT use a locally installed bun 1.4+: it transpiles .tsx differently and fails any test file whose import chain includes .tsx (`Export named 'jsxDEV' not found` — a false failure; zero assertions run, so real regressions in those files would be invisible too).
- Solid DOM tests (the studio `*.test.tsx` series, `octoapp/utils/create-auto-scroll.test.ts`) need `--conditions=browser` (e.g. `bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts <files>`); otherwise `solid-js/web` resolves to the server build (`isServer=true`) and ResizeObserver-dependent logic silently no-ops.

## SolidJS

- Always prefer `createStore` over multiple `createSignal` calls

## Tool Calling

- ALWAYS USE PARALLEL TOOLS WHEN APPLICABLE.

## Browser Automation

Use `agent-browser` for web automation. Run `agent-browser --help` for all commands.

Core workflow:

1. `agent-browser open <url>` - Navigate to page
2. `agent-browser snapshot -i` - Get interactive elements with refs (@e1, @e2)
3. `agent-browser click @e1` / `fill @e2 "text"` - Interact using refs
4. Re-snapshot after page changes
