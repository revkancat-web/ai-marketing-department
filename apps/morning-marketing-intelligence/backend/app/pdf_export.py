"""Turns an already-built report page into a PDF file, so the browser downloads it with no print window.

Local only: Edge (already installed on this PC) prints the page headless with its own throwaway profile.
The route reads no Google data and writes nothing except a temporary file that is deleted straight away.
"""
from __future__ import annotations

import asyncio
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import quote

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import Response

from .security import require_same_origin_write

EDGE_PATHS = (
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
)
MAX_HTML = 5_000_000


def clean_name(name: str) -> str:
    """A Windows-safe file name. The | character is not allowed in file names, so parts are joined with ' - '."""
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', " ", name or "")
    name = re.sub(r"\s+", " ", name).strip(" .")[:150]
    return (name or "report") + ".pdf"


def _render(html: str) -> bytes:
    edge = next((p for p in EDGE_PATHS if Path(p).exists()), None)
    if not edge:
        raise HTTPException(500, "Microsoft Edge was not found on this computer, so the PDF cannot be made.")
    work = Path(tempfile.mkdtemp(prefix="mmi-pdf-"))
    try:
        source, target = work / "report.html", work / "report.pdf"
        source.write_text(html, encoding="utf-8")
        try:
            subprocess.run(
                [edge, "--headless", "--disable-gpu", "--no-first-run", "--no-pdf-header-footer",
                 f"--user-data-dir={work / 'profile'}", f"--print-to-pdf={target}", source.as_uri()],
                timeout=60, check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except subprocess.TimeoutExpired:
            raise HTTPException(504, "The PDF took too long to make. Try again.")
        if not target.exists():
            raise HTTPException(500, "The PDF was not created.")
        return target.read_bytes()
    finally:
        shutil.rmtree(work, ignore_errors=True)


def register(app: FastAPI) -> None:
    @app.post("/api/report/pdf")
    async def report_pdf(request: Request):
        """Body: {"html": "<full report page>", "name": "file name without .pdf"}. Returns the PDF as a download."""
        require_same_origin_write(request)
        try:
            body = await request.json()
        except ValueError:
            raise HTTPException(400, "Send JSON with html and name.")
        html = body.get("html") if isinstance(body, dict) else None
        if not isinstance(html, str) or not html.strip():
            raise HTTPException(400, "No report page was sent.")
        if len(html) > MAX_HTML:
            raise HTTPException(413, "The report page is too large.")
        data = await asyncio.to_thread(_render, html)
        name = clean_name(str(body.get("name", "")))
        ascii_name = name.encode("ascii", "ignore").decode() or "report.pdf"
        return Response(data, media_type="application/pdf", headers={
            "Content-Disposition": f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(name)}"})
