# Oracle Latency Test (Cloudflare Pages)

Browser-based latency test from the visitor's network to a **selected** set of Oracle Cloud
Infrastructure (OCI) regions, with every other OCI commercial region available for comparison
(shown in a separate group). Gated by Cloudflare Turnstile. Independent tool; not affiliated
with Oracle. Provided as is, with no guarantee of accuracy.

## How it works

| Step | Where | What happens |
|---|---|---|
| 1 | Browser | `GET /api/config` returns the Turnstile site key (from env var). |
| 2 | Browser | Turnstile widget renders (explicit mode, action `latency-test`). |
| 3 | Pages Function | `POST /api/verify` validates the token with Siteverify (secret key, visitor IP, idempotency key). For real keys it also checks hostname and action. On success it returns the region list and the visitor's IP/ISP/approximate coordinates from `request.cf`. |
| 4 | Browser | Default scope: the **5 selected regions nearest to the visitor** (all selected regions if location is unknown). "Advanced: choose regions" offers per-region and per-area checkboxes (North America, South America, Europe, Middle East & Africa, Asia Pacific) with Recommended / Select all / Select none. Regions are tested nearest-first. Step 1: every region gets 1 warm-up request (DNS + TCP + TLS, not counted) and 4 timed HTTPS GETs to `https://objectstorage.<region>.oraclecloud.com/`. |
| 5 | Browser | Step 2: contenders (within 10 ms or 15% of the leader of each group, max 5 per group) keep sampling until their best time stops improving (min 12, max 30 samples). |
| 6 | Browser | Two tables (selected / other), each ranked by best time. Copy or CSV export. |

Typical run time: ~10 s default, ~80 s with all 44 regions.

### Metrics

| Column | Meaning |
|---|---|
| Distance | Great-circle distance from the visitor to the region's metro area (approximate; Oracle does not publish exact datacenter sites). |
| Min possible ms | Round-trip floor over a straight fiber path: `2 x distance / 204 km per ms`. |
| Best ms | Lowest measured time. Ranking key. |
| Median ms | Typical measured time. |
| Jitter ms | Mean absolute difference between consecutive samples (same definition common speed tests use). |
| Loss | Failed or timed-out requests. |
| Served from | Datacenter code from the `opc-request-id` header; proves the expected region answered. |

### Location

- Default: city-level coordinates from Cloudflare (`request.cf`), based on the visitor's IP. No prompt. Wrong behind a VPN/SASE tunnel; the page says so.
- Optional: "Use my precise location" asks the browser (Geolocation API). Coordinates stay in the browser and are never sent to the server.

### Summary indicators

- Fastest selected region, and whether it is also the nearest by distance.
- "Possible indirect routing" when the fastest selected region measures at least 25 ms above and 3x its distance floor.
- "Faster region outside the selected set" when an other region beats the best selected region by 5 ms or more.

Probe endpoint facts (verified 2026-12-11): every endpoint returns `404 {"code":"NotFound"}`,
sends `Access-Control-Allow-Origin: *`, and returns an `opc-request-id` header whose prefix
(`iad-1`, `ord-1`, ...) identifies the serving datacenter. The page shows this as
"Served from" to prove the answer came from the expected region.

## Files

```
public/index.html        Page
public/app.js            Turnstile + measurement + rendering
public/styles.css        Styles (light/dark)
public/_headers          Security headers (CSP allows only Turnstile + *.oraclecloud.com)
functions/api/config.js  GET /api/config
functions/api/verify.js  POST /api/verify
lib/regions.js           Region list with support status and coordinates (edit here)
wrangler.toml            Pages project config
.dev.vars.example        Turnstile test keys for local dev
```

## Live deployment

- Pages project: `oracle-latency-test`, Git-connected to this repo (`main` auto-deploys)
- URL: https://oracle-latency-test.pages.dev
- Turnstile widget: `Oracle-Latency-Test` (Managed), hostname `oracle-latency-test.pages.dev`
- `TURNSTILE_SITE_KEY` is set in `wrangler.toml` `[vars]`; `TURNSTILE_SECRET_KEY` is an encrypted Pages secret (never commit it)
- Adding a custom domain: add it to the Pages project AND to the Turnstile widget's hostname list

## Deploy (from scratch)

### 1. Create the Turnstile widget

Cloudflare dashboard > Turnstile > Add widget.

- Widget mode: Managed
- Hostnames: your custom domain (if any) and `<project>.pages.dev`
- Copy the site key and secret key

### 2. Create the Pages project and deploy (Wrangler, direct upload)

From this folder:

```bash
npx wrangler login
npx wrangler pages project create oracle-latency-test --production-branch main
npx wrangler pages deploy
```

`pages deploy` reads `wrangler.toml` (output dir `public`) and bundles `functions/` automatically.

### 3. Set the keys as Pages secrets

```bash
npx wrangler pages secret put TURNSTILE_SITE_KEY   --project-name oracle-latency-test
npx wrangler pages secret put TURNSTILE_SECRET_KEY --project-name oracle-latency-test
npx wrangler pages deploy
```

Redeploy after setting secrets so the new deployment picks them up.

### 4. Custom domain (optional)

Pages project > Custom domains > Set up a custom domain. Make sure the same hostname is in the
Turnstile widget's hostname list, or verification fails with a hostname mismatch.

### Git-based alternative

Push this folder to a repo, then Workers & Pages > Create > Pages > Connect to Git.
Framework preset: None. Build command: blank. Build output directory: `public`.
Set the two secrets under Settings > Variables and Secrets.

## Local testing

```bash
cp .dev.vars.example .dev.vars
npx wrangler pages dev public
# open http://127.0.0.1:8788
```

The test keys always pass and show a "For testing only" banner on the widget. Never deploy them.

## Expected behavior and caveats

- **Console 404s are normal.** Each probe hits an endpoint that answers 404 by design; browsers log these in DevTools.
- **Browser figures run a few ms above a TCP-handshake test** (PowerShell script): each timed request is one round trip plus server response time. Rankings are what matter.
- **Proxies and VPNs:** if the visitor's traffic goes through a VPN, SASE agent, or TLS-inspecting web filter, the test measures the path through that device.
- **Serbia (eu-jovanovac-1) is excluded:** its Object Storage endpoint did not resolve under `oraclecloud.com` on 2026-12-11.
- **Turnstile gates access to the test**, not the timing itself: the region list is only returned after server-side verification. Results are not stored server-side.

## Edit points

- Region list and selected set: `lib/regions.js` (move a region between `OTHER_REGIONS` and `SELECTED`)
- Default scope (`RECOMMENDED_COUNT`), area order (`AREA_ORDER`), sampling and indicator thresholds: constants at the top of `public/app.js`
- Wording: `public/index.html`
- Color thresholds (green < 50 ms, amber < 120 ms): `latencyClass()` in `public/app.js`

## Contributing

Improvements are welcome. Fork the repo, make your change, and open a pull request. Good starting
points: additional regions or providers in `lib/regions.js`, better measurement methods, and
accessibility or translation work on the page. Please test locally with `npx wrangler pages dev public`
(see "Local testing") before opening a pull request.

## Disclaimer

This tool is provided free to the community, as is, without warranty of any kind. Results depend on
the visitor's network, browser and device at the time of testing, and their accuracy cannot be
guaranteed. Oracle, Oracle Cloud and OCI are trademarks of Oracle Corporation; this project is
independent and is not affiliated with, sponsored by or endorsed by Oracle.

## License

[MIT](LICENSE): free to use, copy, modify and share, including commercially, as long as the
license notice stays with the code. Provided as is, without warranty. Created by DP3 Technologies,
Inc. (https://dp3tech.com).
