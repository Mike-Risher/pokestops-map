# Showcase Cell Map

A local research helper for capturing PokéStop map responses and sorting stops into level 14 S2 cells around a center. The center can be selected by street address or coordinates, and the search radius defaults to 2 km; it can be set from 0 to 10 km. Every level 14 cell that intersects the radius is included. The app shows every saved PokéStop inside an included cell, even when that stop lies outside the radius.

## Run it on Windows with Git Bash

Requirements:

- Node.js 16 or later
- npm (included with Node.js)
- Google Chrome or Microsoft Edge

In Git Bash:

```bash
cd /d/PokestopShowcaseMap
npm install
npm start
```

Open <http://127.0.0.1:4173> in your regular browser. From the app, choose an address or enter coordinates, set the radius, then select **Open map and start capture**. That opens a separate Chrome/Edge window with a dedicated profile. Sign in to Pokémon GO there, then pan the game map across the outlined cells. The app collects GraphQL responses while the map loads. The level 14 grid overlay is calculated for the current map viewport as you pan and zoom; it is capped when a zoomed-out view would contain too many cells to draw at once. GraphQL stops are saved wherever they appear, not only inside the active radius.

The center address lookup uses OpenStreetMap's Nominatim service. The entered address is sent to Nominatim to get coordinates; the returned display name is shown as the center label. The output map uses OpenStreetMap tiles and includes attribution.

## Showcase workflow

- One captured stop in a cell is labeled as an **inferred** showcase candidate, based on the assumption that each level 14 cell has one showcase. The label describes captured data and is not proof that scanning was complete.
- Cells with multiple captured stops show candidates. Open a stop on the output map and choose **Mark as confirmed showcase** after you verify it in game. Only one stop per cell can be confirmed at a time.
- If a map response or detail response includes the PokéStop name, the app records it. If not, open the stop's popup in this app and enter the name yourself.
- **Export GeoJSON** downloads cell polygons and stop points, including each stop's cell token and showcase status.

## Components and why

- **Node.js built-ins (`http`, `https`, `fs`, `path`, `child_process`)** run the local-only web server, address lookup, local persistence, and Chrome launcher without adding a framework or sending captured game data to a hosted backend.
- **Playwright Core** connects to the dedicated browser over Chrome DevTools Protocol (CDP) and observes GraphQL responses. Core does not bundle a browser, so the app uses Chrome or Edge already installed on Windows.
- **s2js** calculates point-to-cell distances, level 14 viewport coverings, cell tokens, and polygon vertices. Using S2 geometry avoids deriving cell IDs from visual approximations.
- **Leaflet** renders the output map, cell polygons, and stop markers. OpenStreetMap supplies the map tiles.

## Local files and browser profile

The app binds only to `127.0.0.1`. `showcase-data.json` and the dedicated browser profile live under this project folder on D:. The server reloads `showcase-data.json` at startup, recalculates the current circle's cells from its saved center and radius, and keeps captured stops when you change areas. All saved stops and showcase choices are drawn regardless of the active radius. The **Fit saved stops** button zooms to the full saved dataset. GeoJSON export contains the current search cells and stops inside those cells. Do not share `chrome-profile` or `showcase-data.json`; the profile can contain your login session, and the data file contains captured stop IDs and locations.

If Chrome or Edge is installed in a nonstandard location, set its path before starting:

```bash
export SHOWCASE_CHROME_PATH='/c/Program Files/Google/Chrome/Application/chrome.exe'
npm start
```

Optional settings: `SHOWCASE_PORT` changes the local app port; `SHOWCASE_CDP_PORT` changes the local CDP port (default `9229`).

## Accuracy notes

Coordinates in captured GraphQL records are assigned to S2 cells mathematically. Circle-to-cell intersection uses S2's point-to-cell distance, while the map draws the cell's S2 vertices. A visual scan can still miss a PokéStop if the map did not load that area or its response shape differs from the parser. The response counter shows GraphQL activity, not complete coverage. Compare the output markers against the game map before treating a cell as fully inventoried.
