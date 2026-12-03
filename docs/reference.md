# Reference

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `BUJUS_API_KEY` | none | Live API key. Required. |
| `BUJUS_ENDPOINT` | `https://bujusjuj.us/mcp` | MCP endpoint. Change only for testing. |
| `POKE_QUERY` | empty | Case-insensitive product name substring. Empty means every tracked product. |
| `POKE_RETAILER` | empty | One of `amazon`, `bestbuy`, `costco`, `gamestop`, `hottopic`, `macys`, `pokemoncenter`, `samsclub`, `target`, `walmart`. Empty means every retailer. |
| `POKE_MAX_MARKUP_PCT` | `10` | Skip rows priced more than this percent over MSRP. Integer from -100 to 1000. Rows with no price or no MSRP are kept. |
| `POKE_MIN_CONFIDENCE` | `high` | `high` shows only first-party sightings. `low` also shows unverified community reports. |
| `POKE_KIND` | `restock` | `restock`, `invite`, `drawing`, `queue`, or `any`. |
| `POKE_TIMEOUT_SEC` | `20` | Long-poll timeout per request, 1 to 45 seconds. |
| `POKE_MAC_NOTIFY` | `1` on macOS | Set to `0` to disable macOS notifications. |
| `POKE_STATE_PATH` | `.state/watch.json` | Cursor file. |
| `POKE_SINCE_HOURS` | `24` | `check` window, 1 to 2160 hours. |
| `POKE_LIMIT` | `25` | `check` maximum rows, 1 to 200. |

## Alert fields

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Stable alert id. The watcher dedupes on it. |
| `detectedAt` | ISO 8601 string | When the API detected the drop. |
| `retailer` | string | One of the ten tracked retailers. |
| `kind` | `restock`, `invite`, `drawing`, or `queue` | `restock` is buyable stock. The others are retailer events. |
| `title` | string | Product name. Third-party text, treated as untrusted. |
| `productUrl` | string or null | Retailer product page. |
| `confidence` | `high` or `low` | `high` is a first-party sighting. `low` is an unverified report. |
| `endedAt` | ISO 8601 string or null | Set once the listing sold out or the event ended. |
| `price` | number or null | USD. Null when unknown. |
| `msrp` | number or null | USD. Null when the API has no MSRP on file. |
| `markupPct` | number or null | Price above MSRP in percent. Null when unknown. |

## API facts

- Endpoint: `https://bujusjuj.us/mcp`, MCP over Streamable HTTP, JSON-RPC 2.0.
- Auth: `Authorization: Bearer bjs_...` on every call.
- Key tiers: Live costs $29.99 per month with a 7-day trial and a card. Reference keys are no longer issued.
- `wait_for_drop` and `get_in_stock_now` need a Live key. `list_recent_drops`, `search_tracked_products`, `get_product_msrp`, and `get_retailer_stats` work on any key.
- Rate limits: 120 requests per minute per key, 20,000 tool calls per UTC day on Live. Empty `wait_for_drop` timeouts are not billed.
- Up to 5 concurrent `wait_for_drop` calls per key.

## Scripts

| Command | What it does |
|---|---|
| `npm run check` | One-shot list of recent drops. |
| `npm run watch` | Long-poll and notify. |
| `npm test` | Run the test suite. |
