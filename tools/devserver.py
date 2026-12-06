"""Lokale testserver: serveert docs/ en een test-API (zelfde gedrag als worker/index.js) met SQLite."""
import json
import re
import sqlite3
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

PERSON = "CASE WHEN c.name IS NOT NULL AND trim(c.name) <> '' THEN 'n:' || lower(trim(c.name)) ELSE 'c:' || l.client END"
PHOTO_RE = re.compile(r"^[a-z0-9-]{1,80}/[a-z0-9-]{1,40}$")
ALBUM_RE = re.compile(r"^[a-z0-9-]{1,80}$")


def db_open(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(str(path), check_same_thread=False)
    schema = (Path(__file__).resolve().parent.parent / "worker" / "schema.sql").read_text()
    db.executescript(schema)
    return db


class Handler(SimpleHTTPRequestHandler):
    db = None

    def log_message(self, fmt, *args):
        pass

    def send_json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        try:
            return json.loads(self.rfile.read(n) or b"{}")
        except ValueError:
            return {}

    def do_GET(self):
        u = urlparse(self.path)
        if not u.path.startswith("/api/"):
            # GitHub Pages draait onder /Fotos/: lokaal serveren we vanaf /
            return super().do_GET()
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        route = u.path[4:]
        if route == "/stats":
            album, client = q.get("album", ""), q.get("client", "")
            if not ALBUM_RE.match(album):
                return self.send_json(400, {"error": "Ongeldig album"})
            me = (self.db.execute("SELECT name FROM clients WHERE client=?", (client,)).fetchone() or [""])[0] or ""
            likes = dict(self.db.execute(f"SELECT l.photo, COUNT(DISTINCT {PERSON}) FROM likes l LEFT JOIN clients c ON c.client=l.client WHERE l.album=? GROUP BY l.photo", (album,)))
            com = dict(self.db.execute("SELECT photo, COUNT(*) FROM comments WHERE album=? AND hidden=0 GROUP BY photo", (album,)))
            mine = [r[0] for r in self.db.execute("SELECT DISTINCT l.photo FROM likes l LEFT JOIN clients c ON c.client=l.client WHERE l.album=? AND (l.client=? OR (? <> '' AND lower(trim(c.name)) = lower(trim(?))))", (album, client, me, me))]
            return self.send_json(200, {"likes": likes, "comments": com, "mine": mine, "name": me})
        if route == "/owner/activity":
            if self.headers.get("Authorization") != "Bearer dev-token":
                return self.send_json(401, {"error": "Geen toegang"})
            since = int(q.get("since", "0") or 0)
            l = self.db.execute("SELECT COUNT(*) FROM likes WHERE created>?", (since,)).fetchone()[0]
            c = self.db.execute("SELECT COUNT(*) FROM comments WHERE created>? AND hidden=0", (since,)).fetchone()[0]
            return self.send_json(200, {"likes": l, "comments": c})
        if route == "/owner/timeline":
            if self.headers.get("Authorization") != "Bearer dev-token":
                return self.send_json(401, {"error": "Geen toegang"})
            likes = [dict(zip(("photo", "album", "pk", "wie", "created"), r)) for r in self.db.execute(
                f"SELECT l.photo, l.album, {PERSON} AS pk, COALESCE(MAX(c.name), ''), MIN(l.created) AS created "
                "FROM likes l LEFT JOIN clients c ON c.client=l.client GROUP BY l.photo, pk ORDER BY created DESC LIMIT 5000")]
            com = [dict(zip(("id", "photo", "album", "name", "text", "created"), r)) for r in
                   self.db.execute("SELECT id, photo, album, name, text, created FROM comments WHERE hidden=0 ORDER BY created DESC LIMIT 1000")]
            return self.send_json(200, {"likes": likes, "comments": com})
        if route == "/owner/overview":
            if self.headers.get("Authorization") != "Bearer dev-token":
                return self.send_json(401, {"error": "Geen toegang"})
            rows = self.db.execute("SELECT l.album, COALESCE(MAX(c.name),'Anoniem'), MIN(l.client), COUNT(DISTINCT l.photo), MAX(l.created), GROUP_CONCAT(DISTINCT substr(l.photo, instr(l.photo,'/')+1)) "
                                   f"FROM likes l LEFT JOIN clients c ON c.client=l.client GROUP BY l.album, {PERSON} ORDER BY 5 DESC").fetchall()
            likes = [{"album": r[0], "wie": r[1], "toestel": r[2][:6], "likes": r[3], "laatst": r[4], "fotos": r[5]} for r in rows]
            com = [dict(zip(("id", "photo", "album", "name", "text", "created"), r)) for r in
                   self.db.execute("SELECT id, photo, album, name, text, created FROM comments WHERE hidden=0 ORDER BY created DESC LIMIT 50")]
            return self.send_json(200, {"titles": {}, "likes": likes, "comments": com})
        if route == "/comments":
            photo = q.get("photo", "")
            if not PHOTO_RE.match(photo):
                return self.send_json(400, {"error": "Ongeldige foto"})
            rows = self.db.execute("SELECT id, name, text, created, client=? FROM comments WHERE photo=? AND hidden=0 ORDER BY created", (q.get("client", "-"), photo))
            return self.send_json(200, {"comments": [dict(zip(("id", "name", "text", "created", "mine"), r)) for r in rows]})
        return self.send_json(404, {"error": "Niet gevonden"})

    def do_DELETE(self):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        own = re.match(r"^/api/comments/(\d+)$", u.path)
        adm = re.match(r"^/api/(?:owner|admin)/comments/(\d+)$", u.path)
        if own:  # eigen reactie verbergen (zelfde toestel)
            self.db.execute("UPDATE comments SET hidden=1 WHERE id=? AND client=?", (int(own.group(1)), q.get("client", "-")))
        elif adm and self.headers.get("Authorization") == "Bearer dev-token":
            self.db.execute("UPDATE comments SET hidden=1 WHERE id=?", (int(adm.group(1)),))
        else:
            return self.send_json(404, {"error": "Niet gevonden"})
        self.db.commit()
        return self.send_json(200, {"ok": True})

    def do_POST(self):
        route = urlparse(self.path).path[4:]
        b = self.body()
        if route == "/owner/pair":
            ok = str(b.get("code", "")) == "123456"
            return self.send_json(200 if ok else 400, {"token": "dev-token"} if ok else {"error": "Onjuiste koppelcode."})
        if route.startswith("/owner/"):
            return self.send_json(200, {"ok": True, "sent": 0, "errors": ["lokaal: geen push"]})
        photo, client = str(b.get("photo", "")), str(b.get("client", ""))[:64]
        if not PHOTO_RE.match(photo) or len(client) < 8:
            return self.send_json(400, {"error": "Ongeldig verzoek"})
        album = photo.split("/")[0]
        now = int(time.time() * 1000)
        if route == "/like":
            nm = " ".join(str(b.get("name", "")).split())[:40]
            before = (self.db.execute("SELECT name FROM clients WHERE client=?", (client,)).fetchone() or [""])[0] or ""
            welcome = ""
            if nm and nm.lower() != before.lower():
                known = self.db.execute("SELECT name FROM clients WHERE lower(trim(name))=lower(trim(?)) AND client<>? ORDER BY updated DESC LIMIT 1", (nm, client)).fetchone()
                if known:
                    nm = welcome = known[0]
                self.db.execute("INSERT INTO clients (client, name, updated) VALUES (?,?,?) ON CONFLICT(client) DO UPDATE SET name=excluded.name, updated=excluded.updated", (client, nm, now))
            me = nm or before
            devices = [client] + ([r[0] for r in self.db.execute("SELECT client FROM clients WHERE lower(trim(name))=lower(trim(?))", (me,))] if me else [])
            devices = list(dict.fromkeys(devices))
            ph = ",".join("?" * len(devices))
            has = self.db.execute(f"SELECT COUNT(*) FROM likes WHERE photo=? AND client IN ({ph})", (photo, *devices)).fetchone()[0]
            want = b["like"] if isinstance(b.get("like"), bool) else has == 0
            if want and not has:
                self.db.execute("INSERT OR IGNORE INTO likes (photo, album, client, created) VALUES (?,?,?,?)", (photo, album, client, now))
            elif not want and has:
                self.db.execute(f"DELETE FROM likes WHERE photo=? AND client IN ({ph})", (photo, *devices))
            self.db.commit()
            n = self.db.execute(f"SELECT COUNT(DISTINCT {PERSON}) FROM likes l LEFT JOIN clients c ON c.client=l.client WHERE l.photo=?", (photo,)).fetchone()[0]
            return self.send_json(200, {"count": n, "liked": want, "welcome": welcome, "name": me})
        if route == "/comments":
            if b.get("website"):
                return self.send_json(200, {"ok": True})
            name, text = str(b.get("name", "")).strip()[:40], str(b.get("text", "")).strip()[:1000]
            if not name or not text:
                return self.send_json(400, {"error": "Vul je naam en een reactie in."})
            recent = self.db.execute("SELECT COUNT(*) FROM comments WHERE client=? AND created>?", (client, now - 600000)).fetchone()[0]
            if recent >= 8:
                return self.send_json(429, {"error": "Even rustig aan — probeer het zo nog eens."})
            cur = self.db.execute("INSERT INTO comments (photo, album, name, text, client, created) VALUES (?,?,?,?,?,?)",
                                  (photo, album, name, text, client, now))
            self.db.execute("INSERT INTO clients (client, name, updated) VALUES (?,?,?) ON CONFLICT(client) DO UPDATE SET name=excluded.name, updated=excluded.updated", (client, name, now))
            self.db.commit()
            return self.send_json(200, {"comment": {"id": cur.lastrowid, "name": name, "text": text, "created": now}})
        return self.send_json(404, {"error": "Niet gevonden"})


def serve(out_dir, port, db_path):
    Handler.db = db_open(db_path)
    httpd = ThreadingHTTPServer(("127.0.0.1", port), partial(Handler, directory=str(out_dir)))
    print(f"Fotoalbum lokaal: http://localhost:{port}/  (Ctrl+C om te stoppen)", flush=True)
    httpd.serve_forever()
