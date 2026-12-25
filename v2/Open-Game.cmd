@echo off
cd /d D:\PokestopShowcaseMap\v2
rem Keep this profile and loopback port in sync with server.mjs so capture attaches to the dedicated game window.
start "" "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe" --user-data-dir="D:\PokestopShowcaseMap\v2\game-profile" --remote-debugging-port=9231 --remote-debugging-address=127.0.0.1 --no-first-run --no-default-browser-check https://pokemongo.com/en/map
