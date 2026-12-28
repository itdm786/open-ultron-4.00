@echo off
setlocal
cd /d "%~dp0"
if not exist "src\ultron\voice_ar\ar_JO-kareem-medium.onnx" (
  uv run --no-project --python 3.13 python scripts\build_jarvis.py --voice-only
  if errorlevel 1 echo Arabic voice download failed. Trying local browser voice.
)
uv run --locked --with sherpa-onnx==1.12.39 --extra server --with socksio==1.0.0 --with pycaw==20251023 --with comtypes==1.5.0 python -m ultron.desk_app
if errorlevel 1 pause
