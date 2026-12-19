@echo off
REM Serves the dashboard at http://localhost:8000 so map tiles load like on a real website.
cd /d "%~dp0"
start "" http://localhost:8000
python -m http.server 8000 || py -m http.server 8000 || (echo Python not found. Install it from python.org or just open index.html. & pause)
