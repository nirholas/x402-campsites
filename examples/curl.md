# Raw x402 flow with curl

Exactly what happens on the wire: 402 → pay → 200.

## 1. Free routes first

```bash
curl -s http://localhost:4025/health | jq
curl -s http://localhost:4025/catalog | jq '.campgrounds[] | {campgroundId, name, state}'
```

```json
{ "campgroundId": "232486", "name": "Smokemont Campground", "state": "NC" }
```

`/catalog` gives you **real** recreation.gov facility ids for free. If you
already know which campground you want, skip the paid search and go straight to
availability.

## 2. Hit a paid route without payment → HTTP 402

```bash
curl -si "http://localhost:4025/search?state=CA" | head -40
```

You get `402 Payment Required` with a `PAYMENT-REQUIRED` header, the base64 of
the same JSON object the body carries. It has **one payment-requirements object
per rail** — Base and Solana:

```http
HTTP/1.1 402 Payment Required
Content-Type: application/json
PAYMENT-REQUIRED: eyJ4NDAyVmVyc2lvbiI6Miwi…
```

```json
{
  "x402Version": 2,
  "error": "PAYMENT-SIGNATURE header required — pay in USDC on Base or Solana, your pick.",
  "resource": {
    "url": "http://localhost:4025/search",
    "description": "Campground search — location, agency, site count, amenities, and booking link",
    "mimeType": "application/json"
  },
  "accepts": [
    {
      "scheme": "exact",
      "network": "eip155:84532",
      "amount": "2000",
      "asset": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
      "payTo": "0x40252CFDF8B20Ed757D61ff157719F33Ec332402",
      "maxTimeoutSeconds": 60,
      "extra": { "name": "USDC", "version": "2" }
    },
    {
      "scheme": "exact",
      "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
      "amount": "2000",
      "asset": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
      "payTo": "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW",
      "maxTimeoutSeconds": 60,
      "extra": { "feePayer": "<the facilitator's fee payer>" }
    }
  ],
  "extensions": { "bazaar": { "info": { "input": { … }, "output": { … } }, "schema": { … } } }
}
```

Networks are CAIP-2 ids: `eip155:84532` is Base Sepolia and
`solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` is Solana Devnet (the defaults). With
`NETWORK=base` they are `eip155:8453` and `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`.

`amount` is atomic USDC (6 decimals): `2000` = $0.002 — the same price
on either rail. Filter to the rail you can pay:

```bash
curl -s "http://localhost:4025/search?state=CA" \
  | jq '.accepts[] | select(.network | startswith("solana:"))'
```

## 3. Pay

The `PAYMENT-SIGNATURE` header is base64 JSON wrapping a signature for the rail you
picked — an EIP-3009 USDC transfer authorization on Base, or a signed SPL USDC
transfer on Solana (with `extra.feePayer` as the fee payer, so you need USDC
only). Neither is practical to produce with curl alone, so use the bundled
client, which does the 402 → sign → retry loop for you (EVM rail):

```bash
export PRIVATE_KEY=0x…   # funded Base Sepolia wallet (https://faucet.circle.com)
npm run client
```

Under the hood it re-sends the same request as:

```bash
curl -s "http://localhost:4025/search?state=CA" \
  -H "PAYMENT-SIGNATURE: <base64 signed payment payload>"
```

The payload it base64-encodes is the x402 v2 `PaymentPayload`, which echoes the
`accepts` entry you picked in `accepted`:

```json
{ "x402Version": 2, "resource": { … }, "accepted": { <the accepts entry you picked> },
  "payload": { "signature": "0x…", "authorization": { "from": "0x…", "to": "0x40252C…", "value": "2000", "…": "…" } } }
```

On Solana, `payload` is `{ "transaction": "<base64 signed SPL transfer>" }`.

The server matches `accepted` to the rail you were quoted and verifies it with
the facilitator (one facilitator settles both rails). Then the route runs, and
the payment is settled only if it answers below 400: a 400 or 502 costs nothing.

## 4. HTTP 200 with the artifact and settlement receipt

The 200 body is the campgrounds themselves. The `PAYMENT-RESPONSE` header is
the base64 settlement receipt:

```bash
curl -si … | grep -i PAYMENT-RESPONSE | cut -d' ' -f2 | base64 -d | jq
```

```json
{ "success": true, "transaction": "5v8…", "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
  "payer": "9xQ…" }
```

`network` tells you which chain settled it.

## 5. Reading a search result

```bash
curl -s "http://localhost:4025/search?state=CA" -H "PAYMENT-SIGNATURE: <base64 payload>" \
  | jq '{source, count, first: .campgrounds[0] | {campgroundId, name, parkName, totalSites, amenities}}'
```

```json
{
  "source": "fixture",
  "count": 4,
  "first": {
    "campgroundId": "232447",
    "name": "Upper Pines Campground",
    "parkName": "Yosemite National Park",
    "totalSites": 235,
    "amenities": ["FLUSH_TOILETS", "DRINKING_WATER", "FIRE_RING", "PICNIC_TABLE", "BEAR_LOCKER", "SHOWERS_NEARBY"]
  }
}
```

`source: "fixture"` means `RIDB_API_KEY` is unset. Those `campgroundId` values
are still **real** recreation.gov facility ids, so step 6 returns live data
regardless.

## 6. Site-level availability ($0.003)

```bash
curl -s "http://localhost:4025/availability/232486?startDate=2026-11-10&endDate=2026-11-13" \
  -H "PAYMENT-SIGNATURE: <base64 payload>" \
  | jq '{availabilitySource, window, summary, first: .sites[0]}'
```

```json
{
  "availabilitySource": "recreation.gov",
  "window": { "startDate": "2026-11-10", "endDate": "2026-11-13", "nights": 3 },
  "summary": {
    "totalSites": 142,
    "sitesWithAnyAvailability": 37,
    "sitesAvailableWholeWindow": 31,
    "firstFullyAvailableDate": "2026-11-10"
  },
  "first": {
    "campsiteId": "3251",
    "site": "B006",
    "loop": "Loop B & C",
    "siteType": "STANDARD NONELECTRIC",
    "reserveType": "Site-Specific",
    "nightsAvailable": 3,
    "fullWindowAvailable": true,
    "days": [
      { "date": "2026-11-10", "status": "available" },
      { "date": "2026-11-11", "status": "available" },
      { "date": "2026-11-12", "status": "available" }
    ]
  }
}
```

Just the sites free for the entire window:

```bash
curl -s "http://localhost:4025/availability/232486?startDate=2026-11-10&endDate=2026-11-13" \
  -H "PAYMENT-SIGNATURE: <base64 payload>" \
  | jq '[.sites[] | select(.fullWindowAvailable) | {site, loop, siteType}]'
```

## 7. The field that decides whether to trust it

`availabilitySource` — not `source`:

| Field | Says |
| --- | --- |
| `availabilitySource: "recreation.gov"` | Real live availability |
| `availabilitySource: "fixture"` | The live endpoint was unreachable; the numbers are a deterministic **simulation**. Do not present them as bookable. |
| `source` | Where the campground *metadata* came from (`ridb` or `fixture`). Independent of the above. |

A response can legitimately read `"source": "fixture"` with
`"availabilitySource": "recreation.gov"` — fixture catalog, live availability.

## 8. Booking

This service reports availability; it does not reserve anything. `bookingUrl` in
the response is where a human completes the reservation:

```
https://www.recreation.gov/camping/campgrounds/232486
```
