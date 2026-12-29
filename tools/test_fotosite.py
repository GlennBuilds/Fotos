"""Test van het inlezen, in een tijdelijke map: .venv/bin/python tools/test_fotosite.py"""
import argparse
import contextlib
import io
import json
import os
import subprocess
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from PIL import Image

import fotosite as fs

tmp = tempfile.TemporaryDirectory()
t = Path(tmp.name)
fs.ICLOUD, fs.OUT, fs.DATA, fs.CATALOG = t / "icloud", t / "docs", t / "data", t / "albums.json"
echte_build, fs.build = fs.build, lambda: None
src = fs.ICLOUD / "map"
src.mkdir(parents=True)
album = {"slug": "2026-01-01-x", "source": "map"}


def foto(name, taken, mtime):
    ex = Image.Exif()
    ex[306] = taken
    Image.new("RGB", (60, 40), "red").save(src / name, exif=ex)
    os.utime(src / name, (mtime, mtime))


def stopt(fn, *a, **k):
    try:
        fn(*a, **k)
    except SystemExit:
        return True
    return False


def staat():
    return {f.name: f.read_bytes() for d in (fs.DATA, fs.OUT) for f in d.rglob("*") if f.is_file()}


foto("A-1(4*).jpg", "2026:01:01 10:00:00", 1000)
foto("A-2(4*).jpg", "2026:01:01 11:00:00", 1000)
fs.sync_album(album)
eerst = staat()
assert len(json.loads(eerst["2026-01-01-x.json"])["photos"]) == 2

foto("A-1(4*).jpg", "2026:01:01 10:00:00", 2000)  # opnieuw geëxporteerd, zelfde foto: mag
assert not stopt(fs.sync_album, album)
eerst = staat()
foto("A-1(4*).jpg", "2026:01:01 12:00:00", 3000)  # nummer 1 is nu een andere foto
assert stopt(fs.sync_album, album) and staat() == eerst
foto("A-1(4*).jpg", "2026:01:01 10:00:00", 2000)
foto("B-2(4*).jpg", "2026:01:01 13:00:00", 1000)  # twee keer nummer 2
assert stopt(fs.sync_album, album, force=True) and staat() == eerst
(src / "B-2(4*).jpg").unlink()
(src / "A-2(4*).jpg").unlink()  # foto verdwenen
assert stopt(fs.sync_album, album) and staat() == eerst
fs.sync_album(album, force=True)
assert not (fs.OUT / "img/2026-01-01-x/2-lg.jpg").exists()

# bewerkingen die niet te koppelen zijn worden gemeld
(src / "edit").mkdir()
Image.new("RGB", (60, 40), "blue").save(src / "edit/zonder-datum.jpg")
for n in ("e1.jpg", "e2.jpg"):
    ex = Image.Exif()
    ex.get_ifd(0x8769)[36867] = "2026:01:01 10:00:00"
    Image.new("RGB", (60, 40), "blue").save(src / "edit" / n, exif=ex)
uit = io.StringIO()
with contextlib.redirect_stdout(uit):
    fs.sync_album({**album, "slug": "2026-01-01-y", "bewerkt": "edit"})
assert "niet gebruikt: zonder-datum.jpg" in uit.getvalue() and "e2.jpg gebruikt, e1.jpg niet" in uit.getvalue()

# foto's van anderen: na de eigen foto's, in de volgorde van de namen en dan op nummer (2 vóór 10)
fs.ROOT = t
for naam, stem in [("Bob", "bob-10"), ("Bob", "bob-2"), ("An", "an-1")]:
    (t / "bijdragen/2026-01-01-x" / naam).mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (60, 40), "blue").save(t / "bijdragen/2026-01-01-x" / naam / f"{stem}.jpeg")
eigen = [p["id"] for p in json.loads((fs.DATA / "2026-01-01-x.json").read_text())["photos"]]
fs.sync_album({**album, "bijdragen": ["Bob", "An"]})
ps = json.loads((fs.DATA / "2026-01-01-x.json").read_text())["photos"]
assert [(p["id"], p.get("van")) for p in ps] == [(i, None) for i in eigen] + [("bob-2", "Bob"), ("bob-10", "Bob"), ("an-1", "An")]
assert not fs.pick_cover(album, ps).get("van")
assert stopt(fs.sync_album, {**album, "bijdragen": ["Onbekend"]})

bob = t / "bijdragen/2026-01-01-x/Bob"
met = {**album, "bijdragen": ["Bob", "An"]}
eerst = staat()
for naam in ("bob-3.HEIC", "bob-3.png", "bob-film-1.MOV", "bob-2.jpg"):  # kan niet op de site, of nummer 2 dubbel
    (bob / naam).write_bytes(b"x")
    assert stopt(fs.sync_album, met) and staat() == eerst, naam
    (bob / naam).unlink()
Image.new("RGB", (40, 60), "green").save(bob / "bob-2.jpeg")  # zonder opnametijd: kan een andere foto zijn
os.utime(bob / "bob-2.jpeg", (5000, 5000))
assert stopt(fs.sync_album, met) and staat() == eerst
fs.sync_album(met, force=True)
# een foto die naar iemand anders verhuist (zelfde nummer) komt onder de nieuwe naam, en een naam mag veranderen
van = lambda: {p["id"]: p.get("van") for p in json.loads((fs.DATA / "2026-01-01-x.json").read_text())["photos"] if p.get("van")}
os.rename(bob / "bob-10.jpeg", bob.parent / "An/bob-10.jpeg")
fs.sync_album(met)
assert van() == {"bob-2": "Bob", "an-1": "An", "bob-10": "An"}
os.rename(bob, bob.parent / "Bobbie")
fs.sync_album({**met, "bijdragen": ["Bobbie", "An"]})
assert van()["bob-2"] == "Bobbie"
os.rename(bob.parent / "Bobbie", bob)
# eigen map: wat geen jpg is wordt gemeld, behalve het filmpje dat bij een Live Photo hoort
live = next(p for p in src.iterdir() if p.suffix == ".jpg")
for n in ("los.HEIC", "los.mov", live.stem + ".mov"):
    (src / n).write_bytes(b"x")
uit = io.StringIO()
with contextlib.redirect_stdout(uit):
    fs.sync_album(met)
assert "alleen jpg: los.HEIC, los.mov\n" in uit.getvalue()
for n in ("los.HEIC", "los.mov", live.stem + ".mov"):
    (src / n).unlink()
(t / "bijdragen/2026-01-01-x/Leeg").mkdir()
assert stopt(fs.sync_album, {**met, "bijdragen": ["Bob", "An", "Leeg"]})
m = fs.DATA / "2026-01-01-x.json"
m.write_text(json.dumps({**json.loads(m.read_text()), "films": [{"id": "bob-film-1", "van": "Bob"}]}))  # stond online, nu niet meer in de map
assert stopt(fs.sync_album, met)
fs.sync_album(met, force=True)

args = argparse.Namespace(folder="typfout", title="T", place=None, category=None, description=None, slug="2026-01-02-t", cover=None, min_rating=3)
assert stopt(fs.cmd_add, args) and not fs.CATALOG.exists()
args.folder = "map"
fs.cmd_add(args)
assert [a["slug"] for a in json.loads(fs.CATALOG.read_text())] == ["2026-01-02-t"]

# een album dat uit de lijst valt, verdwijnt niet vanzelf van de site
fs.SITE = t / "site.json"
fs.SITE.write_text(json.dumps({"title": "T", "owner": "Test", "base_url": "http://x/"}))
echte_build()
lijst = fs.CATALOG.read_text()
fs.CATALOG.write_text("[]")
eerst = staat()
assert stopt(echte_build) and staat() == eerst
echte_build(force=True)
assert not (fs.OUT / "album/2026-01-02-t").exists() and not (fs.OUT / "img/2026-01-02-t").exists()
fs.CATALOG.write_text(lijst)

# soortenlijst: niveaus en reeksen; een lijst zonder tabs wist de namen niet
fs.DETS = t / "dets"
dets = fs.DETS / "s.json"
fs.save_json(dets, {"fotos": {"1": {"sci": "Oud", "niveau": "Soort", "url": "http://soort"}}, "zelfde_vondst": {"9": "1"}})
tsv = t / "lijst.tsv"
eerst = dets.read_text()
tsv.write_text("1  Mycena inclinata  Fraaisteelmycena  Research Grade\n")
det = argparse.Namespace(slug="s", lijst=str(tsv))
assert stopt(fs.cmd_determinaties, det) and dets.read_text() == eerst
tsv.write_text("Foto\tnaam\tnl\tstatus\n1\tMycena inclinata\tFraaisteelmycena\tResearch Grade\n2-3\tInsecta (Klasse)\t-\tNeeds ID\n")
fs.cmd_determinaties(det)
nu = json.loads(dets.read_text())
assert {k: (v["sci"], v["nl"], v["niveau"], v["url"], v["zeker"]) for k, v in nu["fotos"].items()} == {
    "1": ("Mycena inclinata", "Fraaisteelmycena", "Soort", "http://soort", True),
    "2": ("Insecta", "", "Klasse", "", False), "3": ("Insecta", "", "Klasse", "", False)}
assert nu["zelfde_vondst"] == {"9": "1"}
# eigen filmpjes in de bronmap: alleen met "films", en te grote filmpjes worden passend gemaakt
fs.FILM_MAX = 60_000
subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x240:d=2", "-b:v", "2M", "-metadata", "creation_time=2026-01-01T09:30:00Z", str(src / "x-film-2.mp4")], check=True)
fs.sync_album({**met, "films": True})
film = [x for x in json.loads(m.read_text())["films"] if not x.get("van")]
assert film == [{"id": "x-film-2", "w": 960, "h": 720, "duur": 2, "taken": datetime(2026, 1, 1, 9, 30, tzinfo=timezone.utc).astimezone().replace(tzinfo=None).isoformat()}], film
assert 0 < (fs.OUT / "img/2026-01-01-x/x-film-2.mp4").stat().st_size < 60_000

# omslag met een eigen uitsnede: los bestand, de foto zelf blijft heel, en zonder uitsnede weer weg
fs.sync_album({**met, "uitsnede": [10, 0, 50, 50]}, force=True)
om = json.loads(m.read_text())["omslag"]
with Image.open(fs.OUT / f"img/2026-01-01-x/{om['id']}-lg.jpg") as im:
    assert im.size == (om["w"], om["h"]) and all(om["id"] != p["id"] for p in json.loads(m.read_text())["photos"])
fs.sync_album(met)
assert "omslag" not in json.loads(m.read_text()) and not list((fs.OUT / "img/2026-01-01-x").glob("omslag*"))

print("ok")

# raster met ritme: alle foto's precies één keer, geen staande foto alleen als het anders kan
ars = [1.5, .67, 1.5, .67, .67, 1.5, .67, .67, .67, .67, .67, .67, .67, 1.5, .67, .67, .67, 1.5, 1.5, 1.5, .67, .67, 1.5, 1.5]
rows = fs.rows_phone(ars)
assert sum(rows) == len(ars) and max(rows) <= 4
i = 0
for k in rows:
    assert k > 1 or ars[i] >= 1
    i += k
assert fs.rows_phone([.67]) == [1] and fs.rows_phone([]) == []

# leeftijd op de dag van het album
from datetime import date
g = date(2025, 1, 31)
for d, w in [(date(2025, 1, 30), None), (g, "net geboren"), (date(2025, 2, 1), "1 dag oud"), (date(2025, 2, 13), "13 dagen oud"), (date(2025, 2, 14), "2 weken oud"),
             (date(2025, 4, 30), "12 weken oud"), (date(2025, 5, 1), "3 maanden oud"), (date(2026, 1, 30), "11 maanden oud"), (date(2027, 1, 31), "2 jaar oud")]:
    assert fs.leeftijd(g, d) == w, (d, fs.leeftijd(g, d))
print("ok: raster en leeftijd")
