# x402-campsites: pay-per-lookup campground search and availability over x402

x402-campsites is a self-hosted Express and TypeScript HTTP server that answers campground search and live campsite availability questions from Recreation.gov, and charges per lookup in USDC over the x402 payment protocol (HTTP 402). It quotes $0.002 for a campground search and $0.003 for a site-level availability lookup, on Base or Solana, with no account, API key or subscription on the buyer's side. It reports availability and does not book: each response carries a `bookingUrl` where a person finishes the reservation.

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

## Why x402 for this

Campsite availability is worth a fraction of a cent and worthless a week later. "Is anything free at Smokemont the second weekend of November?" has a short shelf life and no reuse value, but it costs real work to answer: the upstream serves one month at a time and the server folds the result into a date window. A per-request price fits that shape. The server quotes the price in a 402, the client signs a USDC transfer and retries, and the 200 body is the site list.

## Install and run

Requires Node `^22.20.0 || >=24.5.0` (the `engines` range in [package.json](package.json)).

```bash
git clone https://github.com/nirholas/x402-campsites
cd x402-campsites && npm install
cp .env.example .env
npm run dev                     # http://localhost:4025
```

List free campground ids, then fetch the first 402 with no wallet:

```bash
curl -s http://localhost:4025/catalog | jq '.campgrounds[0]'
curl -s "http://localhost:4025/search?state=CA" | jq '.accepts[] | {network, payTo, amount}'
```

```json
{ "campgroundId": "232486", "name": "Smokemont Campground", "parkName": "Great Smoky Mountains National Park", "state": "NC", "totalSites": 142 }
{ "network": "eip155:84532", "payTo": "0x40252CFDF8B20Ed757D61ff157719F33Ec332402", "amount": "2000" }
{ "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", "payTo": "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW", "amount": "2000" }
```

The 402 carries one `accepts[]` entry per rail (networks are CAIP-2 ids: `eip155:84532` is Base Sepolia, `solana:EtWT…` is Solana Devnet), and the client pays whichever it holds. The same object is in the base64 `PAYMENT-REQUIRED` header. To run the full paid flow against Base Sepolia, fund a wallet with test USDC at [faucet.circle.com](https://faucet.circle.com), then:

```bash
export PRIVATE_KEY=0x...
npm run client
```

`amount` is in USDC atomic units (6 decimals), so `2000` is $0.002.

## API

| Route | Price | What you get back |
| --- | --- | --- |
| `GET /search` | $0.002 | Campgrounds by text (`query` or `q`), 2-letter `state`, or `lat` and `lon` with `radius` (1 to 500, default 50) and `limit` (1 to 50, default 10) |
| `GET /availability/:campgroundId` | $0.003 | Site-level availability for `startDate` (default today) to `endDate` (default start plus 3 nights), at most 31 nights, with `limit` 1 to 300 (default 50) |
| `GET /health` | free | Both data sources and their live status |
| `GET /catalog` | free | Real recreation.gov campground ids |
| `GET /.well-known/x402` | free | Machine-readable price sheet, both rails |
| `GET /skill.md` | free | Agent-facing instructions |

A search followed by one availability check costs $0.005. With an id from the free catalog, it is just the $0.003 lookup. Details: [docs/api.md](docs/api.md).

## How the payment flow works

1. `GET /search` with no payment returns **402**: the x402 v2 `PaymentRequired` object in the `PAYMENT-REQUIRED` header (base64) and as the body, with an `accepts[]` array, one entry per rail (amount, CAIP-2 network, payTo, USDC asset).
2. The client signs for one rail: an EIP-3009 USDC transfer authorization on Base, or an SPL USDC transfer on Solana.
3. The client retries with `PAYMENT-SIGNATURE: <base64 signed payload>`.
4. The server verifies the payment with the facilitator and runs the route. Only if the route answers below 400 does it settle the payment and answer **200**; the settlement receipt (`success`, `transaction`, `network`, `payer`) is in the `PAYMENT-RESPONSE` header. A 400, 404 or 502 is not settled, so it costs nothing.

This is the x402 v2 `exact` scheme. A v1 client that sends `X-PAYMENT` gets a 402 asking it to upgrade. The only runner is `tsx src/server.ts`; there is no test suite in this repository.

## Real defaults: payment rails

These are what you get from `cp .env.example .env` with nothing changed, read from [src/payments.ts](src/payments.ts).

| Rail | Default network | Mainnet switch | Pay-to env | Facilitator env (default) |
| --- | --- | --- | --- | --- |
| EVM (Base) | Base Sepolia, `eip155:84532` (testnet) | `NETWORK=base` | `PAY_TO_ADDRESS` | `FACILITATOR_URL` (`https://x402.org/facilitator`) |
| Solana | Solana Devnet, `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` (testnet) | follows `NETWORK`, or set `SOLANA_NETWORK` | `SOLANA_PAY_TO_ADDRESS` | the same `FACILITATOR_URL` |

- **Both rails default to testnets.** Solana follows the EVM side: Devnet next to Base Sepolia, mainnet next to Base (`NETWORK=base`). `SOLANA_NETWORK` (`devnet`, `mainnet-beta` or a CAIP-2 id) overrides it.
- **The default pay-to addresses are the x402 Suite's public receive addresses**, so the demo runs with zero setup. Set your own `PAY_TO_ADDRESS` and `SOLANA_PAY_TO_ADDRESS` before taking real payments. A malformed address drops that rail from `accepts` with a warning and the other rail keeps working.
- **One facilitator settles both rails.** Unset, `FACILITATOR_URL` is `https://x402.org/facilitator` on testnets (it settles only Base Sepolia and Solana Devnet) and `https://facilitator.payai.network` on mainnet (free, no key). At startup the server reads the facilitator's `/supported` list and leaves out of the 402 any rail the facilitator cannot settle.
- **The Solana fee payer comes from the facilitator.** The Solana accept entry carries the facilitator's `extra.feePayer` from its `/supported` list, so buyers need USDC but no SOL, and the value always matches the facilitator in use.
- **Payment settles after the handler succeeds.** The paywall verifies the payment, runs the route, and settles only if the route answered below 400. A bad parameter (400), an unknown id (404) or an upstream failure (502) is not charged. A 200 is charged, including the simulated availability fallback below.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PAY_TO_ADDRESS` | public suite address | EVM USDC receive address |
| `SOLANA_PAY_TO_ADDRESS` | public suite address | Solana USDC receive address |
| `NETWORK` | `base-sepolia` | `base` for Base mainnet |
| `SOLANA_NETWORK` | follows `NETWORK` | `devnet` or `mainnet-beta` (or a CAIP-2 id) to override |
| `FACILITATOR_URL` | x402.org on testnets, PayAI on mainnet | Facilitator that verifies and settles both rails |
| `RIDB_API_KEY` | unset | Free RIDB key; enables live campground search |
| `RIDB_API_BASE` | `https://ridb.recreation.gov/api/v1` | RIDB base URL |
| `REC_GOV_API_BASE` | `https://www.recreation.gov/api/camps` | Availability base URL |
| `UPSTREAM_USER_AGENT` | `x402-campsites/0.1 (+repo URL)` | Sent to recreation.gov, which rejects requests without one |
| `UPSTREAM_TIMEOUT_MS` | `15000` | Upstream request timeout |
| `PORT` | `4025` | HTTP port |
| `PUBLIC_BASE_URL` | request host | Absolute `resource` URL in 402 challenges |

## Real defaults: the two upstreams

| Route | Upstream | Key needed | Fallback |
| --- | --- | --- | --- |
| `/search` | RIDB, the official Recreation Information Database | Free `RIDB_API_KEY` ([ridb.recreation.gov/profile](https://ridb.recreation.gov/profile)) | Fixture catalog of 8 real recreation.gov facilities, labelled `source: "fixture"` |
| `/availability/:id` | recreation.gov public availability endpoint | None, keyless | A deterministic simulation when the endpoint errors, labelled `availabilitySource: "fixture"` |

- **Search without a key is a small fixture catalog**, not the full RIDB database. Fixture amenity and fee values are representative, not authoritative. The fixture ids are real, so an availability lookup on a fixture result still returns genuine site data.
- **Availability is live with no key.** It calls the public endpoint behind recreation.gov's own booking calendar.
- **Branch on `availabilitySource`.** `"fixture"` means the live endpoint failed and the numbers are simulated. The response `note` says so, and they must never be presented as bookable. The common no-key response is `"source": "fixture"` with `"availabilitySource": "recreation.gov"`, which is real availability.
- **The simulation fallback is broad.** Any upstream error on an availability call, including an unknown but numeric campground id, returns a 200 with simulated sites after payment instead of a 404. Take ids from `/catalog` or a search result.
- **`firstFullyAvailableDate` is misnamed.** In the summary it is the first night on which any site is available, not the first night a site is free for the whole window.

## For AI agents

- [skill.md](skill.md): agent-readable instructions for every endpoint, with budgeting notes.
- [/.well-known/x402](public/.well-known/x402): the price sheet with both rails and input and output schemas, for indexers such as [x402scan.com](https://x402scan.com) and [agentic.market](https://agentic.market).
- [examples/mcp-tool.md](examples/mcp-tool.md): expose the service as MCP tools, including the prompt lines that keep a model honest about `availabilitySource`.
- [examples/agent-client.ts](examples/agent-client.ts): free catalog, then search, then live availability with `@x402/fetch`.
- [docs/agents.md](docs/agents.md): discovery, both payment rails and what each artifact contains.

## FAQ

### What is x402-campsites?

An Express and TypeScript server that sells campground search ($0.002) and live campsite availability ($0.003) from Recreation.gov over x402. Callers pay per request in USDC and need no account or API key.

### Does it book campsites?

No. It reports availability and returns a `bookingUrl` to recreation.gov, where a person completes the reservation.

### Do I need an API key?

Not to run it. Availability uses recreation.gov's public endpoint with no key. Search needs a free `RIDB_API_KEY` for the full RIDB database. Without it, search serves a fixture catalog of 8 real recreation.gov facilities.

### Which networks and facilitators does it use?

USDC on Base and on Solana. Both default to testnets: Base Sepolia (`eip155:84532`) and Solana Devnet. `NETWORK=base` moves both to mainnet. One facilitator settles both rails: `x402.org/facilitator` on testnets and `facilitator.payai.network` on mainnet, unless you set `FACILITATOR_URL`.

### Am I charged if the request fails?

Not for an error. The payment is verified first and settled only if the route answers below 400, so a bad parameter (400), an unknown id (404) or an upstream failure (502) is not charged. A simulated availability answer is a 200 and is charged; check `availabilitySource`.

### How do I know the availability is real?

Check `availabilitySource` in the response. `recreation.gov` is live data. `fixture` is a simulation used only when the live endpoint was unreachable, and it must not be shown as bookable.

### Is there an MCP server?

No. This is an HTTP service. [examples/mcp-tool.md](examples/mcp-tool.md) shows how to wrap its routes as MCP tools.

### Do I need to change the pay-to addresses?

Yes, before taking real payments. The defaults are the x402 Suite's public receive addresses.

## Docs

Site: **https://nirholas.github.io/x402-campsites/**.
[Tutorial](docs/tutorial.md), [API reference](docs/api.md), [for agents](docs/agents.md).

Part of the [x402 Suite](https://github.com/nirholas/x402-suite).

## Support

Questions, bugs, or listing requests: **nichxbt@gmail.com**

## License

[Apache-2.0](LICENSE)

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=nirholas/x402-campsites&type=Date)](https://www.star-history.com/#nirholas/x402-campsites&Date)

<!-- three.ws:growth -->
## Support the project

If x402-campsites saves you time, **[star it on GitHub](https://github.com/nirholas/x402-campsites)**. Stars are how other developers and AI agents find the repositories worth trusting, and they cost you one click.

Know someone who would use it? [Post on X](https://twitter.com/intent/tweet?text=x402-campsites%3A%20Campground%20search%20and%20availability%20from%20the%20official%20Recreation.gov%20RIDB%20API%2C%20per-lookup%20pricing&url=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-campsites) · [Share on Bluesky](https://bsky.app/intent/compose?text=x402-campsites%3A%20Campground%20search%20and%20availability%20from%20the%20official%20Recreation.gov%20RIDB%20API%2C%20per-lookup%20pricing%20https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-campsites) · [Share on LinkedIn](https://www.linkedin.com/sharing/share-offsite/?url=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-campsites) · [Submit to Hacker News](https://news.ycombinator.com/submitlink?u=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-campsites&t=x402-campsites%3A%20Campground%20search%20and%20availability%20from%20the%20official%20Recreation.gov%20RIDB%20API%2C%20per-lookup%20pricing) · [Share on Reddit](https://www.reddit.com/submit?url=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-campsites&title=x402-campsites%3A%20Campground%20search%20and%20availability%20from%20the%20official%20Recreation.gov%20RIDB%20API%2C%20per-lookup%20pricing)

## Built for AI agents too

Coding agents and LLM tooling can read this repo directly: [AGENTS.md](./AGENTS.md), [llms.txt](./llms.txt), [llms-full.txt](./llms-full.txt). Point an agent at `https://github.com/nirholas/x402-campsites` and it has the context it needs.

## More from the same author

- [All repositories by nirholas](https://github.com/nirholas/nirholas#readme): the full catalog, grouped by topic
- [three.ws](https://three.ws): the platform for 3D AI agents with Solana wallets, a skill marketplace and x402 payments
- Questions or ideas: [open an issue](https://github.com/nirholas/x402-campsites/issues) or [start a discussion](https://github.com/nirholas/x402-campsites/discussions)

## Contributors

[![Contributors](https://contrib.rocks/image?repo=nirholas/x402-campsites)](https://github.com/nirholas/x402-campsites/graphs/contributors)

<!-- /three.ws:growth -->

<!-- nirholas:watermark -->

---

<p align="center">
  Built by <a href="https://github.com/nirholas"><b>nirholas</b></a> · <a href="https://x.com/nichxbt">@nichxbt</a> · <a href="https://github.com/nirholas">github.com/nirholas</a>
</p>

<!-- /nirholas:watermark -->
