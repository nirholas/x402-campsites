# AGENTS.md

Operating notes for AI coding agents (Claude Code, Codex, Cursor, Copilot and others) working in this repository. Everything here is derived from the files actually in the tree, so trust it over guesses, and update it when the facts change.

## What this repository is

x402-campsites is a self-hosted Express and TypeScript server for campground search and live campsite availability from Recreation.gov, priced per lookup in USDC over x402 on Base or Solana. It reports availability and does not book.

- Homepage: https://nirholas.github.io/x402-campsites/
- Source: https://github.com/nirholas/x402-campsites
- Primary language: TypeScript
- License: Apache License 2.0 (see the LICENSE file)

## Repository layout

- `src/server.ts`: Express app, routes (`/search`, `/availability/:campgroundId`, `/health`, `/catalog`, `/.well-known/x402`, `/skill.md`) and error mapping.
- `src/payments.ts`: the x402 paywall. Builds the Base and Solana rails from env, answers 402 challenges, verifies through the facilitator, and settles only after the route answered below 400. The protocol layer (x402 v2 headers, CAIP-2 networks, facilitator, Bazaar extension) is `src/x402.ts`, shared verbatim across the suite: do not edit it per repo.
- `src/service.ts`: search and availability logic, parameter parsing, the live-versus-fixture fallbacks and the result shapes.
- `src/ridb.ts`: RIDB and recreation.gov upstream clients (`RIDB_API_KEY`, timeouts, User-Agent).
- `src/fixtures.ts`: the 8-facility fixture catalog and the deterministic availability simulation.
- `src/schemas.ts`: generated from `public/openapi.json` by `npm run schemas`. Do not hand-edit.
- `public/`: `openapi.json`, the `.well-known/x402` price sheet, the app-served `index.html`, favicon and og image.
- `docs/`: the GitHub Pages site (`index.html`, sitemap, llms.txt) plus `api.md`, `agents.md`, `tutorial.md`. Pages is served from `main:/docs`.
- `examples/`: `agent-client.ts` (run with `npm run client`), `curl.md`, `mcp-tool.md`.
- `scripts/gen-schemas.ts`, `skill.md`, `openapi.json`, `plugins/x402-campsites/`: schema generator, agent instructions and the Claude Code plugin skill.

## Setup

```bash
npm install
cp .env.example .env
```

Node `^22.20.0 || >=24.5.0`.

## Commands

| Task | Command |
|---|---|
| dev server (port 4025) | `npm run dev` |
| type-check and compile | `npm run build` |
| run the compiled server | `npm start` |
| regenerate `src/schemas.ts` | `npm run schemas` |
| paid end-to-end client | `npm run client` (needs `PRIVATE_KEY` for a funded Base Sepolia wallet) |

There is no test suite and no lint script. `npm run build` (strict `tsc`) is the only automated check, so run it before you consider a change finished. If it fails on code you did not touch, say so in your report.

## Known behaviours to keep in mind

- The paywall in `src/payments.ts` verifies, calls `next()`, and settles only if the handler answered below 400 (`settleOnSuccess` in `src/x402.ts` holds the response back until then). A paid request that fails with a 4xx or 5xx is not charged; any 200 is.
- The Solana accept carries the facilitator's `extra.feePayer` from its `/supported` list. Both rails default to testnets (Base Sepolia + Solana Devnet) and one `FACILITATOR_URL` settles both.
- `availability()` in `src/service.ts` catches every upstream error and falls back to the simulation, so an unknown numeric campground id returns a 200 with `availabilitySource: "fixture"`. `NotFoundError` is defined but never thrown.
- `summary.firstFullyAvailableDate` is the first night on which any site is available, not a fully available window.
- An ISO-shaped but invalid date such as `2026-13-01` passes the regex and can raise a 500 (not charged, since the paywall only settles below 400).

## Conventions

- TypeScript runs in strict mode; do not loosen `tsconfig.json` to make an error go away.
- `.env` files are gitignored; never commit credentials, and read configuration from environment variables.
- Commit messages follow Conventional Commits (`type(scope): summary`), matching the existing history.
- Read the surrounding code before adding to it, and match its naming, file organisation and error-handling style.
- Keep `README.md` accurate: if a change alters behaviour, commands or configuration, update the docs in the same commit.
- Do not leave TODO comments, stub functions, placeholder data or commented-out code behind. Finish what you start or leave it out.
- Small, focused commits with a subject line that describes the change, not the act of committing.

## Where to raise things

- Bugs and feature requests: https://github.com/nirholas/x402-campsites/issues
- Questions and ideas: https://github.com/nirholas/x402-campsites/discussions
- Security issues: report privately at https://github.com/nirholas/x402-campsites/security/advisories/new, never in a public issue.
