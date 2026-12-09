"""Starts the app on 127.0.0.1:8000 only. Usage: .venv\\Scripts\\python.exe scripts\\serve.py"""
import sys
from pathlib import Path

APP_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(APP_DIR))

import uvicorn  # noqa: E402

if __name__ == "__main__":
    uvicorn.run("backend.app.main:app", host="127.0.0.1", port=8000, reload=False,
                proxy_headers=False, server_header=False, app_dir=str(APP_DIR))
