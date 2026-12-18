/**
 * Agent client example: find campgrounds, then check which individual sites are
 * free over a date window — paying per lookup with x402 v2.
 *
 * This service is dual-rail: every 402 quotes USDC on **Base** and on **Solana**,
 * and the client picks. This example registers the official EVM scheme with
 * `@x402/fetch`, so it pays on Base; the commented section at the bottom shows
 * the Solana signer, and examples/curl.md has the raw wire format.
 *
 * Usage:
 *   export PRIVATE_KEY=0x…                  # testnet wallet with Base Sepolia USDC
 *   export BASE_URL=http://localhost:4025   # optional
 *   npm run client
 *
 * Free testnet USDC on Base Sepolia: https://faucet.circle.com
 */
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:4025";
const pk = process.env.PRIVATE_KEY;
if (!pk) {
  console.error(
    "Set PRIVATE_KEY to a funded Base Sepolia wallet key (free USDC: https://faucet.circle.com)",
  );
  process.exit(1);
}

const client = new x402Client().register(
  "eip155:*",
  new ExactEvmScheme(privateKeyToAccount(pk as `0x${string}`)),
);
// Refuse any single payment above 100000 atomic USDC units = $0.10.
const MAX_PER_CALL = 100_000n;
client.onBeforePaymentCreation(async ({ selectedRequirements }) => {
  if (BigInt(selectedRequirements.amount) > MAX_PER_CALL) {
    return { abort: true, reason: `price ${selectedRequirements.amount} is above the per-call cap` };
  }
});
const payFetch = wrapFetchWithPayment(fetch, client);

// 1. Free: which data sources is this deployment on?
const health = await (await fetch(`${BASE_URL}/health`)).json();
console.log(`Service: ${health.service}`);
console.log(`  search source:       ${health.searchSource}`);
console.log(`  availability source: ${health.availabilitySource}`);
console.log(`  rails: ${health.rails}`);

// 2. Free: real campground ids. If you already know the campground you want,
//    skip the paid search entirely and go straight to availability.
const catalog = await (await fetch(`${BASE_URL}/catalog`)).json();
console.log(`\nFree catalog — ${catalog.campgrounds.length} real recreation.gov ids:`);
for (const c of catalog.campgrounds.slice(0, 4)) {
  console.log(`  ${c.campgroundId.padEnd(8)} ${c.name} (${c.state}, ${c.totalSites} sites)`);
}

// 3. Free: inspect the unpaid 402 to see both rails and the exact price.
const unpaid = await fetch(`${BASE_URL}/search?state=NC`);
const header = unpaid.headers.get("PAYMENT-REQUIRED");
if (unpaid.status === 402 && header) {
  const quote = decodePaymentRequiredHeader(header);
  console.log("\n402 quote — accepted rails:");
  for (const a of quote.accepts) {
    console.log(`  ${a.network.padEnd(42)} ${a.amount.padStart(8)} atomic USDC → ${a.payTo}`);
  }
}

// 4. Paid ($0.002): search.
console.log("\nSearching campgrounds in NC …");
const searchRes = await payFetch(`${BASE_URL}/search?state=NC`);
if (!searchRes.ok) {
  console.error(`Search failed: ${searchRes.status}`, await searchRes.text());
  process.exit(1);
}
const search = await searchRes.json();
console.log(`Source: ${search.source}  found: ${search.count}`);
for (const c of search.campgrounds) {
  console.log(
    `  ${c.campgroundId.padEnd(8)} ${c.name.padEnd(34)} ${String(c.totalSites).padStart(4)} sites  ${c.parkName}`,
  );
}
if (search.source === "fixture") {
  console.log("  (fixture catalog — set RIDB_API_KEY for the full live catalog)");
}

const receipt = searchRes.headers.get("PAYMENT-RESPONSE");
if (receipt) {
  console.log("\nPAYMENT-RESPONSE (settlement receipt):");
  console.log(JSON.stringify(decodePaymentResponseHeader(receipt), null, 2));
}

// 5. Paid ($0.003): live site-level availability for the first result.
const target = search.campgrounds[0];
const startDate = "2026-11-10";
const endDate = "2026-11-13";
console.log(`\nChecking ${target.name} for ${startDate} → ${endDate} …`);
const avail = await (
  await payFetch(`${BASE_URL}/availability/${target.campgroundId}?startDate=${startDate}&endDate=${endDate}`)
).json();

// This is the field to branch on: "recreation.gov" is real, "fixture" is not.
if (avail.availabilitySource !== "recreation.gov") {
  console.log(`  !! availabilitySource=${avail.availabilitySource} — SIMULATED, do not treat as bookable`);
  console.log(`  ${avail.note}`);
} else {
  console.log("  availabilitySource: recreation.gov (live)");
}

const s = avail.summary;
console.log(
  `  ${s.sitesAvailableWholeWindow} of ${s.totalSites} sites free for all ${avail.window.nights} nights` +
    ` (${s.sitesWithAnyAvailability} have at least one night)`,
);
console.log(`  first date with any opening: ${s.firstFullyAvailableDate ?? "none in window"}`);

for (const site of avail.sites.filter((x: { fullWindowAvailable: boolean }) => x.fullWindowAvailable).slice(0, 5)) {
  console.log(`    site ${site.site.padEnd(6)} ${site.loop.padEnd(14)} ${site.siteType}`);
}

console.log(`\n  Book at: ${avail.bookingUrl}`);
console.log("  (this service reports availability; it does not reserve anything)");
console.log("\nTotal spent this run: $0.005 (search $0.002 + availability $0.003)");

// ————— Paying on the Solana rail instead —————
//
// Same routes, same prices, same artifacts — only the signer differs. Register
// the official SVM scheme next to (or instead of) the EVM one; the client picks
// whichever rail it has a signer for. The Solana entry in `accepts` looks like
// this on an unmodified server (Solana Devnet next to Base Sepolia):
//
//   {
//     "scheme": "exact",
//     "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
//     "amount": "2000",                                          // $0.002
//     "asset": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",   // USDC mint
//     "payTo": "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW",
//     "extra": { "feePayer": "<the facilitator's fee payer>" }
//   }
//
// The facilitator's fee payer covers the SOL network fee, so the buyer needs
// USDC only.
//
//   import { ExactSvmScheme } from "@x402/svm/exact/client";
//   import { createKeyPairSignerFromBytes } from "@solana/kit";
//   import { base58 } from "@scure/base";
//
//   const signer = await createKeyPairSignerFromBytes(base58.decode(process.env.SOLANA_PRIVATE_KEY!));
//   const client = new x402Client().register("solana:*", new ExactSvmScheme(signer));
//   const payFetch = wrapFetchWithPayment(fetch, client);
//   const res = await payFetch(`${BASE_URL}/search?state=NC`);   // identical shape to the EVM path
