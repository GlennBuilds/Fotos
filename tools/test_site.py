"""Test van de site zelf, in een onzichtbare Chrome met een verzonnen album: .venv/bin/python tools/test_site.py"""
import argparse
import json
import shutil
import subprocess
import tempfile
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from PIL import Image

import fotosite as fs

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
SLUG = "2026-01-01-x"

# draait in de pagina, vóór app.js; met ?dicht is de opslag van de browser geblokkeerd en is een naam niet verplicht
STAPPEN = """<script>
const $ = (s) => document.querySelector(s);
if (location.search === "?dicht") {
  for (const k of ["getItem", "setItem"]) Storage.prototype[k] = () => { throw new Error("dicht"); };
  $("#site-data").textContent = $("#site-data").textContent.replace('"naamplicht": true', '"naamplicht": false');
}
const meld = (x) => fetch("/api/klaar", { method: "POST", body: JSON.stringify(x) });
const tot = (wat, f) => new Promise((ok, mis) => {
  const t = Date.now(), kijk = () => (f() ? ok() : Date.now() - t > 5000 ? mis(new Error("lukt niet: " + wat)) : setTimeout(kijk, 50));
  kijk();
});
const toont = (id) => { // de foto staat open én is de foto die je in beeld ziet
  const b = $(".lb-track"), i = PHOTOS.indexOf(id);
  return $(".lb").classList.contains("show") && location.hash === "#" + id && Math.abs(b.scrollLeft - i * (b.clientWidth + 20)) < 2;
};
const PHOTOS = ["1", "2", "bob-1", "bob-film-1"];
const film = () => performance.getEntriesByType("resource").some((r) => r.name.endsWith(".mp4"));
const kruisje = async (wat) => { $(".lb-close").click(); await tot(wat, () => $(".lb").hidden && !location.hash); };
addEventListener("error", (e) => meld(e.message));
addEventListener("load", async () => {
  try {
    $('.tile[data-id="2"]').click();
    await tot("foto openen", () => toont("2"));
    history.back();
    await tot("terug sluit de foto", () => $(".lb").hidden);
    history.forward();
    await tot("vooruit opent hem weer", () => toont("2"));
    location.hash = "#1";
    await tot("andere foto via een link", () => toont("1"));
    await kruisje("kruisje gaat terug tot het album");
    $('.tile[data-id="2"]').click();
    await tot("foto opnieuw openen", () => toont("2"));
    $(".lb-act.info").click();
    await tot("paneel open", () => $(".lb").classList.contains("panel-open"));
    location.hash = "#1";
    await tot("link met het paneel open", () => toont("1"));
    history.back();
    await tot("terug sluit alleen het paneel", () => !$(".lb").classList.contains("panel-open") && toont("1"));
    await kruisje("kruisje na het paneel");
    location.hash = "#bob-1";
    await tot("foto uit een melding", () => toont("bob-1") && $(".lb-title").textContent === "Foto van Bob");
    $(".lb-act.info").click();
    await tot("paneel open na een melding", () => $(".lb").classList.contains("panel-open"));
    history.back();
    await tot("terug sluit ook dan alleen het paneel", () => !$(".lb").classList.contains("panel-open") && toont("bob-1"));
    $(".lb-act.info").click();
    await tot("paneel open om te vegen", () => $(".lb").classList.contains("panel-open"));
    $(".lb-track").scrollLeft -= $(".lb-track").clientWidth + 20;
    await tot("vegen met het paneel open", () => toont("2"));
    $(".lb-pclose").click();
    await new Promise((r) => setTimeout(r, 300));
    await tot("kruisje van het paneel blijft bij de foto", () => !$(".lb").classList.contains("panel-open") && toont("2"));
    $(".lb-act.like").click();
    await tot("vraag om je naam voor terug", () => !$(".lb-ask").hidden);
    history.back();
    await tot("terug sluit ook de naamvraag", () => $(".lb").hidden && $(".lb-ask").hidden);
    $('.tile[data-id="bob-1"]').click();
    await tot("foto openen na de naamvraag", () => toont("bob-1") && $(".lb-ask").hidden);
    $(".lb-act.like").click();
    await tot("vraag om je naam", () => !$(".lb-ask").hidden);
    $(".lb-ask input").value = "Oma"; $(".lb-ask-card").requestSubmit();
    await tot("eerste like", () => $(".lb-act.like").ariaPressed === "true");
    $(".lb-prev").click();
    await tot("vorige foto", () => toont("2"));
    $(".lb-act.like").click();
    await tot("tweede like zonder nieuwe vraag", () => $(".lb-act.like").ariaPressed === "true" && $(".lb-ask").hidden);
    await kruisje("kruisje na liken");
    await new Promise((r) => setTimeout(r, 300));
    if (!$(".maker").open || film()) throw new Error("filmpje opgehaald terwijl het niet open is");
    $('.tile[data-id="bob-film-1"]').click();
    await tot("filmpje openen", () => toont("bob-film-1") && $(".lb-title").textContent === "Filmpje van Bob");
    $(".lb-play").click();
    await tot("filmpje ophalen", film);
    await tot("melding als het filmpje niet laadt", () => document.body.textContent.includes("Dit filmpje laadt niet") && !$(".busy"));
    $(".lb-prev").click();
    await tot("van het filmpje terug naar een foto", () => toont("bob-1"));
    meld("goed");
  } catch (e) { meld(e.message); }
});
</script>"""

likes, uitslag, klaar = [], [], threading.Event()


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def antwoord(self, d):
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(d).encode())

    def do_GET(self):
        return self.antwoord({"likes": {}, "comments": {}, "mine": [], "name": ""}) if self.path.startswith("/api/") else super().do_GET()

    def do_POST(self):
        b = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path == "/api/like":
            likes.append((b["photo"], b["name"]))
            return self.antwoord({"count": 1, "liked": b["like"], "name": b["name"]})
        self.antwoord({})
        uitslag.append(b)
        klaar.set()


t = Path(tempfile.mkdtemp())
fs.ROOT, fs.ICLOUD, fs.OUT, fs.DATA, fs.DETS, fs.CATALOG, fs.SITE = t, t / "icloud", t / "docs", t / "data", t / "dets", t / "albums.json", t / "site.json"
bob = t / "bijdragen" / SLUG / "Bob"
for d in (fs.ICLOUD / "map", bob):
    d.mkdir(parents=True)
for f in (fs.ICLOUD / "map/A-1.jpg", fs.ICLOUD / "map/A-2.jpg", bob / "bob-1.jpg"):
    Image.new("RGB", (600, 400), "teal").save(f)
fs.save_json(fs.CATALOG, [{"slug": SLUG, "source": "map", "title": "Proef", "min_rating": 0, "bijdragen": ["Bob"]}])
fs.save_json(fs.SITE, {"title": "Proef", "owner": "Test", "base_url": "http://localhost/", "api": "x", "naamplicht": True})
fs.cmd_sync(argparse.Namespace(slug=None, force=False))
m = fs.DATA / f"{SLUG}.json"
fs.save_json(m, {**fs.load_json(m, {}), "films": [{"id": "bob-film-1", "van": "Bob", "w": 600, "h": 400, "duur": 9}]})  # het filmpje zelf hoeft niet te bestaan
fs.build()
pagina = fs.OUT / "album" / SLUG / "index.html"
pagina.write_text(pagina.read_text("utf-8").replace("</body>", STAPPEN + "</body>"), "utf-8")
ThreadingHTTPServer.request_queue_size = 128  # anders valt er op een drukke Mac een bestand weg
server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=str(fs.OUT)))
threading.Thread(target=server.serve_forever, daemon=True).start()
try:
    for vraag in ("", "?dicht"):
        likes.clear(), uitslag.clear(), klaar.clear()
        chrome = subprocess.Popen([CHROME, "--headless=new", f"--user-data-dir={t / ('chrome' + vraag[1:])}", "--no-first-run", "--window-size=500,900",  # smal: het paneel werkt zoals op een telefoon
                                   f"http://localhost:{server.server_port}/album/{SLUG}/{vraag}"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        klaar.wait(40)
        chrome.terminate()
        chrome.wait()
        assert uitslag == ["goed"], (vraag, uitslag or "geen antwoord van Chrome")
        assert likes == [(f"{SLUG}/bob-1", "Oma"), (f"{SLUG}/2", "Oma")], (vraag, likes)
finally:
    server.shutdown()
    shutil.rmtree(t, ignore_errors=True)
print("ok: site in Chrome")
