# Maps and offline areas

Core stores one copy of each requested tile under `maps/` in its data folder. Concurrent requests share a fetch. The cache, provider metadata and Admin selections survive restarts and Run changes. An offline miss returns HTTP 503. A bearing without terrain keeps its full wedge.

## API 1

Use the [shared client](../../packages/atlas-client/README.md#maps-and-ground-heights). These HTTPS paths are relative to `/runs/{run}/maps`. Reads use the same credentials as file downloads. The Admin write uses the live upload token. JSON shapes live in the [API schema](../../packages/atlas-api/api.json).

| Method and suffix | Result |
| --- | --- |
| GET base | `MapInfo` with `tiles` and `terrain`, each with `provider`, `maxZoom` and `credits` links |
| GET `/tiles/{z}/{x}/{y}` | Mapbox vector tile, `application/vnd.mapbox-vector-tile` |
| GET `/terrain/{z}/{x}/{y}` | 512 × 512 Terrarium RGB PNG, `image/png`. Metres = R × 256 + G + B / 256 − 32768 |
| GET `/height?latitude=47.4&longitude=8.5` | `GroundHeight`, e.g. `{"height":444.203125}` |
| GET `/providers` | Admin only. `MapProviders` with each provider ID and `keySet` |
| POST `/providers` | Admin only. Send `SetMapProviders` and receive a matching acceptance or refusal. Interface activity and the Run log record the actor, decision time and provider IDs without keys or key status. |

XYZ uses Web Mercator with a northwest origin. Invalid coordinates return 400. An absent regional tile above zoom 12 returns 404. Core retains this coverage result to find the same parent tile offline. The two installed adapters are keyless. Optional provider keys stay in Core's owner-only `providers.json`, outside Run archives, logs and client responses.

## Offline operating area

An Admin sends one WebSocket `selectArea` request with a request ID and an `outline`. The four WGS84 bounds run west to east and south to north within Web Mercator. Each span must be positive. One rectangle cannot wrap across the date line. The shared [client example](../../packages/atlas-client/README.md#offline-operating-area) shows the request and watch.

Every role receives the same optional `area` in snapshots and updates. It contains the outline, integer `percent` and `status` (`downloading`, `ready` or `failed`). Acceptance publishes the new outline at 0%. A ready area at 100% includes both sources. Reselection replaces the outline immediately and leaves cached tiles available.

Core includes the tiles containing the boundary points and all lower zooms. The OpenFreeMap adapter supplies successive batches of up to 3,000 tiles. Core finishes each batch before starting the next. Mapterhorn covers the whole rectangle through zoom 12 and adds the intersecting part of every regional archive through its local maximum. Overlapping archives count each tile once. A regional 404 records a hole so Core can use its cached parent offline.

The Run log records one attributed `areaSelected` in activity. Core writes `areaProgress` only when the completed fraction of planned tiles advances by a whole percent, at most 100 times including completion. A provider failure stops preparation and records `areaFailed` at the last percentage. Only reselection or a Core restart retries. Restart checks the cache, requests only missing data and skips already reported percentages.

The active Run log restores the area. At Run end Core saves it in SQLite for the next Run's `started` entry. A download continues across immediate Run turnover. A failed area stays failed through that turnover.

## Sources and height calculation

- [OpenFreeMap TileJSON](https://tiles.openfreemap.org/planet) supplies the current edition's tile URL through zoom 14. Credit OpenFreeMap, OpenMapTiles and OpenStreetMap using the returned links.
- [Mapterhorn](https://mapterhorn.com/data-access) supplies lossless Terrarium WebP. Its [archive index](https://download.mapterhorn.com/download_urls.json) lists global detail through zoom 12 and regional maxima through 18. A regional archive may have holes. Height lookup descends from its maximum to the first available tile through zoom 12. Offline, Core can also read a previously requested terrain tile without the index. Both point queries and sight lines read the pixel containing the point. [Attribution](https://mapterhorn.com/attribution) lists the underlying providers.
- Core rasterizes [coverage](https://single-archive-tiles.mapterhorn.com/coverage.json) at pixel centres, using the zoom 14 parent above that layer's limit. Regional polygons override overlapping `glo30`. Their survey datum is unspecified, so those pixels pass through unchanged. Empty ocean coverage preserves zero.
- For GLO-30 only, Core calculates H96 = H08 + N08 − N96. It bilinearly samples the NGA [EGM2008 2.5-minute](https://cdn.proj.org/us_nga_egm08_25.tif) and [EGM96 15-minute](https://cdn.proj.org/us_nga_egm96_15.tif) grids distributed by PROJ. The first conversion downloads about 83 MB of grids. Core rounds the result to 1/256 metre and caches the PNG.

## Live comparison, 2026-12-27

The [separate check](../checks/maps.js) reads [NASADEM HGT V001](https://planetarycomputer.microsoft.com/api/stac/v1/collections/nasadem/items/NASADEM_HGT_n25e028) at exact one-arcsecond posts in Egypt's Western Desert. The [NASA reference](https://forum.earthdata.nasa.gov/viewtopic.php?t=5916) uses EGM96. Each open sample spans at most 3 m of relief across a 7 × 7 post window. The check requires an absolute difference below 5 m to catch gross errors. This small comparison does not establish global accuracy.

| Latitude | Longitude | NASADEM m | Core m | Core minus NASADEM m |
| ---: | ---: | ---: | ---: | ---: |
| 25.90 | 28.30 | 173 | 172.336 | −0.664 |
| 25.90 | 28.80 | 432 | 431.957 | −0.043 |
| 25.80 | 28.30 | 169 | 167.957 | −1.043 |
| 25.75 | 28.35 | 184 | 183.031 | −0.969 |
| 25.65 | 28.50 | 157 | 156.566 | −0.434 |

Run from the repository root after `npm run build`. This fetches one NASADEM raster, the geoid grids and individual provider tiles. The test also decodes a live vector tile and compares a Swiss zoom 18 survey tile pixel for pixel.

```sh
export TMPDIR="$HOME/.cache/atlas-maps"
mkdir -p "$TMPDIR"
export NASADEM="$TMPDIR/NASADEM_HGT_n25e028.tif"
token=$(curl -fsSL https://planetarycomputer.microsoft.com/api/sas/v1/token/nasadem |
  node -p 'JSON.parse(require("node:fs").readFileSync(0,"utf8")).token')
curl -fsSL "https://nasademeuwest.blob.core.windows.net/nasadem-cog/v001/NASADEM_HGT_n25e028.tif?$token" -o "$NASADEM"
unset token
node --test core/checks/maps.js
```

Reference raster SHA-256 was `ccb6adfe3cc046690a9e92661e301601bff9780bd7ddb8fcd6efa3803074766b`. Live provider editions can change.
