# Showcase Cell Map v2

Use Node.js, npm and Chrome or Edge. In Git Bash, open the directory containing this README and run:

```bash
npm ci
npm test
npm start
```

Open http://127.0.0.1:4174. The Windows launchers are shortcuts for the original installation on D:. For another location use npm start.

The offline suite tests route coverage, restart and retry behavior, history persistence, and 36 combinations of scan evidence and stop counts. The browser and tests share public/inference.js. The suite does not exercise the live game.

1. Select **Open game map** and sign in through the dedicated Chrome window. Leave it open. The app enables PokéStops and uses the saved center when available. On first use, choose your own location.
2. Set the radius before pressing **Find**. Use a city, a complete street address including city and state, or coordinates. Address searches go to OpenStreetMap Nominatim.
3. **Check zoom** compares stop IDs in the common area of two live samples. Zoom 16 is the scan setting based on a downtown test. Zoom 15 showed limited results. Different places or future game changes may produce different results.
4. Select **Auto Scan**. Use other windows normally. Avoid moving, minimizing or resizing the game map during a scan. Pause preserves the route. Stop clears the route and keeps captured stops. Changing the search area replaces the current route.
5. Review visited cells and inferred showcases. Export GeoJSON includes the entire level 14 cells touching the circle and their saved stops. Manual showcase confirmation and names work as in v1.

## Coverage

A serpentine route covers the projected bounding boxes of whole cells with 30 percent overlap. View progress records verified camera positions independently of response evidence. The app matches the game's successful level 14 PokéStop requests to returned S2 rows, including level 16 descendants. It retries missing cells once at their centers at zoom 16. Only Check zoom uses zoom 17. The latest interruption is kept in scan-progress.json.error. Back up scan-progress.json before using Stop if you need the route for debugging. Cells without returned rows are tracked separately from camera coverage. Coverage cannot prove that every individual stop was served. A single stop in a cell is only an inferred candidate.

## Local files

The v2 directory is independent of the v1 data file. Keep game-profile, chrome-profile, showcase-data.json and scan-progress.json private. The game profile uses loopback debugging port 9231. The local map saves stops outside the target area when they appear in a response. The search count and GeoJSON export are limited to the target cells. Closing Git Bash stops the server. Reopen the launcher to restart.

The map integration depends on the game's Google Maps frame, layer controls and GraphQL response format. If the game page changes, check that the layer and zoom are still detected before relying on coverage.

## Map legend

- Purple fill means no planned view for this cell has been visited.
- Amber fill means some views have been visited.
- Green fill means every planned view for the cell was visited, even when no stops were returned.
- Gold outline marks the center cell, regardless of its fill. Gray outlines show the surrounding grid.
- Blue dots mark ordinary stops, large yellow dots mark a single saved stop when the most recent full visit has matching response evidence, large red dots mark manually confirmed showcases and the dashed red circle marks the search radius.

## Saved coverage

Each checkpoint records fully visited level 14 cells in the private scan-coverage.json file. The last full visit and matching response flag survive Stop, search changes and restarts. The active route is separate. Auto Scan still covers the full selected area. Show scan history fits all recorded cells without changing the game camera. Fit target returns to the current area.

Teal means previously scanned. Green means visited in this run. Amber takes precedence during a partial rescan. Hover over a cell for its stop count. Click it to see the last full visit in the sidebar. A new full visit replaces the previous response flag. Inference requires one saved stop and a full visit with a matching response. Saved stops alone never create coverage.
