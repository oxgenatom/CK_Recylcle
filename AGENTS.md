<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Production releases

- Multiple chats may deploy this project. Before creating a production deployment, resolve the currently active `ck-recycle.vercel.app` deployment again and build from that exact source. Abort and rebase if the active deployment changed while preparing the release. Never deploy an older `.local` release snapshot without merging intervening production changes.
- Preserve the receipt list draft-delete action at the right end of desktop rows (and at the bottom right on mobile). Check the live CSS for the `.receipt-list-entry` action column and `.draft-delete` no-wrap styling after promotion, alongside checks for the feature being released.

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
