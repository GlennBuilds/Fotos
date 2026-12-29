"""Lokale testserver: serveert docs/ en stuurt /api/* door naar de echte Worker (wrangler dev) met een lokale D1-database."""
import signal
import subprocess
import sys
import urllib.error
import urllib.request
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

WORKER = Path(__file__).resolve().parent.parent / "worker"
WRANGLER = WORKER / "node_modules/.bin/wrangler"


class Handler(SimpleHTTPRequestHandler):
    api = ""

    def log_message(self, fmt, *args):
        pass

    def proxy(self):
        n = int(self.headers.get("Content-Length") or 0)
        headers = {k: self.headers[k] for k in ("Content-Type", "Authorization") if self.headers[k]}
        req = urllib.request.Request(self.api + self.path[4:], data=self.rfile.read(n) if n else None, headers=headers, method=self.command)
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                code, body = r.status, r.read()
        except urllib.error.HTTPError as e:
            code, body = e.code, e.read()
        except OSError:
            code, body = 502, b'{"error": "De lokale Worker draait (nog) niet."}'
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        return self.proxy() if self.path.startswith("/api/") else super().do_GET()

    do_POST = do_DELETE = proxy


def serve(out_dir, port, root):
    own = root / "api/wrangler.jsonc"  # de familiesite heeft eigen instellingen
    local = ["-c", str(own if own.exists() else WORKER / "wrangler.toml"), "--local", "--persist-to", str(root / ".dev/d1")]
    seed = "INSERT OR REPLACE INTO meta VALUES ('pair_code', '123456|9999999999999|999'); DELETE FROM meta WHERE key LIKE 'pair_tries%'"
    for sql in (["--file", str(WORKER / "schema.sql")], ["--command", seed]):
        subprocess.run([WRANGLER, "d1", "execute", "DB", *local, *sql], cwd=WORKER, check=True, stdout=subprocess.DEVNULL)
    Handler.api = f"http://127.0.0.1:{port + 1000}"
    signal.signal(signal.SIGTERM, lambda *_: sys.exit())  # anders blijft wrangler doordraaien
    worker = subprocess.Popen([WRANGLER, "dev", *local, "--ip", "127.0.0.1", "--port", str(port + 1000), "--var", "ADMIN_KEY:dev-token", "BESLOTEN:off"], cwd=WORKER, stdin=subprocess.DEVNULL)
    try:
        print(f"Fotoalbum lokaal: http://localhost:{port}/  (koppelcode 123456, Ctrl+C om te stoppen)", flush=True)
        ThreadingHTTPServer.request_queue_size = 128  # anders vallen foto's weg als de browser er veel tegelijk vraagt
        ThreadingHTTPServer(("127.0.0.1", port), partial(Handler, directory=str(out_dir))).serve_forever()
    finally:
        worker.terminate()
