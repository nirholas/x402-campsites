# For AI agents

How an autonomous agent discovers this service, pays, and what it gets back.

## Discovery

Three artifacts are published for machines:

1. **[`skill.md`](https://github.com/nirholas/x402-campsites/blob/main/skill.md)**
   (repo root, also served at `{BASE_URL}/skill.md`) — plain-language
   instructions an LLM can read directly: endpoints, prices, params, response
   schemas, error codes, and budgeting notes.
2. **`{BASE_URL}/.well-known/x402`** — the machine-readable price sheet
   (`x402Version: 2`, the live payment rails, `resources[]` with price/networks/asset/input+output schemas).
   Each resource carries an `accepts[]` array listing **both rails**, so a
   budgeting agent knows before it spends whether it can pay from its Base
   balance, its Solana balance, or either. Registries like
   [x402scan.com](https://x402scan.com), the **x402 Bazaar**, and
   [agentic.market](https://agentic.market) index this format — submit your
   deployment URL there so agents find you without prior knowledge.
3. **`openapi.json`** (OpenAPI 3.1, including the 402 response schema) for
   codegen-style clients.

Every 402 also carries the x402 Bazaar discovery extension (`extensions.bazaar`)
with two halves: `input` describes how to build the request (method, path and query parameters)
and `output` is the JSON Schema of the 200 body you get once you have paid. Both
are generated from `openapi.json`, so a single 402 challenge is enough to call
`/search` or `/availability/:campgroundId` correctly without fetching anything
else first.

## Protocol version

This service speaks **x402 v2**: `x402Version: 2` in every challenge, the
challenge in the `PAYMENT-REQUIRED` header (base64, same object as the body),
the payment in `PAYMENT-SIGNATURE`, the receipt in `PAYMENT-RESPONSE`, and
CAIP-2 network ids (`eip155:84532`, `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`).
A v1 client that sends `X-PAYMENT` gets a 402 telling it to upgrade. Use a v2
client such as `@x402/fetch`.

## Paying — two rails, your pick

Every paid route answers an unpaid request with a 402 whose `accepts[]` array
holds one payment-requirements object per rail:

| Rail | Network (default, CAIP-2) | Asset | payTo |
| --- | --- | --- | --- |
| EVM | Base Sepolia `eip155:84532` (or Base `eip155:8453`) | USDC | `0x40252CFDF8B20Ed757D61ff157719F33Ec332402` |
| Solana | Solana Devnet `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` (or mainnet `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`) | USDC | `WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW` |

One facilitator settles both rails: `x402.org/facilitator` on testnets,
`facilitator.payai.network` on mainnet, unless the operator sets
`FACILITATOR_URL`. Match on `network`, sign for that chain, and retry with
`PAYMENT-SIGNATURE`. The price, the route, and the returned artifact are
identical either way. The payment is settled only if the route answers below
400, so a bad parameter or an upstream error costs nothing.

### EVM with `@x402/fetch`

```ts
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";

const client = new x402Client().register(
  "eip155:*",
  new ExactEvmScheme(privateKeyToAccount(process.env.PRIVATE_KEY as `0x${string}`)),
);
// Refuse anything over $0.05 (50000 atomic units) before it is signed.
client.onBeforePaymentCreation(async ({ selectedRequirements }) =>
  BigInt(selectedRequirements.amount) > 50_000n ? { abort: true, reason: "over cap" } : undefined,
);
const payFetch = wrapFetchWithPayment(fetch, client);
const res = await payFetch(
  "https://campsites.example.com/availability/232486?startDate=2026-11-10&endDate=2026-11-13",
);
const { availabilitySource, summary, sites } = await res.json();   // delivered now
```

The wrapper handles 402 → sign EIP-3009 USDC authorization → retry with
`PAYMENT-SIGNATURE`.

### Solana

Register the official SVM scheme on the same client; it builds the SPL USDC
transfer for the Solana `accepts` entry, with the facilitator's
`extra.feePayer` paying the SOL network fee, so the caller needs only USDC:

```ts
import { ExactSvmScheme } from "@x402/svm/exact/client";
import { createKeyPairSignerFromBytes } from "@solana/kit";
import { base58 } from "@scure/base";

const signer = await createKeyPairSignerFromBytes(base58.decode(process.env.SOLANA_PRIVATE_KEY!));
const client = new x402Client().register("solana:*", new ExactSvmScheme(signer));
const payFetch = wrapFetchWithPayment(fetch, client);
const artifact = await (await payFetch(url)).json();
```

## Check `/catalog` before paying for a search

`GET /catalog` is free and returns real recreation.gov facility ids for the
popular parks. If the campground you want is there, skip `/search` and pay only
the $0.003 availability lookup.

## What you get back

- **`/search`** — campgrounds with location, agency, park, site count, amenity
  codes, a nightly fee where available, and a booking link.
- **`/availability/:id`** — a per-site breakdown (`site`, `loop`, `siteType`,
  and a day-by-day status array) plus a summary: how many sites have any
  availability, how many are free the whole window, and the first date with an
  opening. Sorted whole-window-available first.
- The USDC settlement receipt is in the `PAYMENT-RESPONSE` response header —
  base64 JSON with `success`, `transaction`, `network` (CAIP-2) and `payer`.
  Decode with `decodePaymentResponseHeader` from `@x402/core/http`, or
  `JSON.parse(atob(header))`.

Nothing here is a job you come back for. Every paid response contains the thing
you bought.

## The one field that decides whether availability is real

**`availabilitySource`**, not `source`. They are different fields and they can
disagree:

| `availabilitySource` | Meaning |
| --- | --- |
| `"recreation.gov"` | Real live availability from the endpoint behind recreation.gov's own booking calendar |
| `"fixture"` | That endpoint was unreachable. The numbers are a **deterministic simulation** — never tell a user a site is bookable |

`source` only describes where the campground *metadata* came from (`ridb` or
`fixture`). The ordinary no-key configuration produces
`"source": "fixture"` with `"availabilitySource": "recreation.gov"` — fixture
catalog, genuine live availability — because the fixture entries carry real
facility ids.

Branch on `availabilitySource`. Getting this backwards is the one way this
service can make an agent confidently wrong.

## This service reports; it does not book

There is no reservation endpoint. Every availability response carries a
`bookingUrl` pointing at recreation.gov, and that is where a human completes the
booking. An agent should hand over the link, never imply it has held a site.

Availability also moves fast — campsite inventory turns over in minutes during
release windows. Cite `retrievedAt` rather than presenting a result as durable.

## Budgeting

- `/catalog` and `/health`: **free**.
- Search: **$0.002**.
- Availability for one campground: **$0.003**.
- The runaway pattern is a sweep — checking ten campgrounds is $0.03 and reads as
  one user request. Narrow with `/search` first, and bound the fan-out in your
  agent rather than relying on a per-call spend cap.
- Read `amount` from the 402 rather than hardcoding prices, so an
  operator's repricing never surprises you.

## MCP integration

To give Claude these abilities as tools (`campground_catalog`,
`search_campgrounds`, `check_availability`, plus a free `service_info`), see
[`examples/mcp-tool.md`](https://github.com/nirholas/x402-campsites/blob/main/examples/mcp-tool.md) —
a complete MCP server plus the `claude_desktop_config.json` entry and the
system-prompt lines that keep a model honest about `availabilitySource`.

## Operator checklist for agent traffic

- Keep `/.well-known/x402` accurate — agents budget from it before paying, and it
  must list both rails if you accept both.
- Keep both `PAY_TO_ADDRESS` and `SOLANA_PAY_TO_ADDRESS` set unless you mean to
  turn a rail off; dropping one halves the wallets that can pay you.
- Get the free `RIDB_API_KEY` so search covers the full catalog rather than the
  eight-campground fixture set.
- Set a real `UPSTREAM_USER_AGENT`. The recreation.gov availability endpoint is
  public but not contractual — keep request volume sane and stay reachable.
- Set `PUBLIC_BASE_URL` in production so the `resource` in your 402 matches your
  real URL.
- List the deployment on x402scan.com / the x402 Bazaar / agentic.market.

Questions or listing help: **nichxbt@gmail.com**
