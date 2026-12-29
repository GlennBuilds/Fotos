"""Maakt de iconen in src/assets/ uit tools/icoon.html (met Chrome): .venv/bin/python tools/icoon.py"""
import base64
import re
import subprocess
import tempfile
from pathlib import Path

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
HIER = Path(__file__).parent
DOEL = HIER.parent / "src/assets"

with tempfile.TemporaryDirectory() as t:
    dom = subprocess.run([CHROME, "--headless=new", f"--user-data-dir={t}", "--no-first-run", "--dump-dom", (HIER / "icoon.html").as_uri()],
                         capture_output=True, text=True, timeout=60, check=True).stdout
png = dict(re.findall(r'id="i(\d+)" src="data:image/png;base64,([^"]+)"', dom))
assert set(png) == {"512", "192", "180"}, "Chrome heeft niet alle maten getekend"
for n, b in png.items():
    (DOEL / f"icon-{n}.png").write_bytes(base64.b64decode(b))
(DOEL / "icon.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192"><clipPath id="r"><rect width="192" height="192" rx="43"/></clipPath>'
                               f'<image width="192" height="192" clip-path="url(#r)" href="data:image/png;base64,{png["192"]}"/></svg>\n', "utf-8")
print("Iconen gemaakt")
