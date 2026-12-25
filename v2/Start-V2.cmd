@echo off
cd /d D:\PokestopShowcaseMap\v2
rem Reuse a running server. A second process would compete for the same port and data files.
curl.exe -fsS http://127.0.0.1:4174/api/state >nul 2>nul
if not errorlevel 1 goto open
start "Showcase Map V2" "C:\Program Files\Git\bin\bash.exe" -lc "cd /d/PokestopShowcaseMap/v2 && npm start"
rem Wait for the state endpoint before opening the dashboard so the first request does not race server startup.
for /l %%i in (1,1,15) do (
  timeout /t 1 /nobreak >nul
  curl.exe -fsS http://127.0.0.1:4174/api/state >nul 2>nul
  if not errorlevel 1 goto open
)
echo Could not start Showcase Map V2. Check the Git Bash window.
pause
exit /b 1
:open
start "" http://127.0.0.1:4174
