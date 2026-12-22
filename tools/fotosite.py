#!/usr/bin/env python3
"""Fotoalbum-generator.

Gebruik (vanuit de projectmap):
  .venv/bin/python tools/fotosite.py add "10. Photos/2026/2026.11.07_Naam" --title "..." --place "..." --category Natuur
  .venv/bin/python tools/fotosite.py sync [slug]     # foto's (opnieuw) verwerken uit iCloud
  .venv/bin/python tools/fotosite.py build           # HTML opnieuw maken in docs/
  .venv/bin/python tools/fotosite.py serve           # lokaal bekijken op http://localhost:8765 (met test-API)
  .venv/bin/python tools/fotosite.py publish -m "Nieuw album"   # sync + build + commit + push

Originelen worden alleen gelezen, nooit aangepast.
"""
import argparse
import datetime as dt
import html
import json
import math
import math
import re
import shutil
import subprocess
import sys
import os
import unicodedata
import urllib.error
import urllib.request
from pathlib import Path

CODE = Path(__file__).resolve().parent.parent
# Tweede site (bv. de afgeschermde familiesite) met eigen albums/site.json/docs, maar dezelfde code en stijl.
ROOT = Path(os.environ.get("FOTOSITE_ROOT") or CODE)
SRC = CODE / "src"
OUT = ROOT / "docs"
DATA = ROOT / "data" / "albums"
DETS = ROOT / "data" / "determinaties"
CATALOG = ROOT / "albums.json"
SITE = ROOT / "site.json"
ICLOUD = Path.home() / "Library/Mobile Documents/com~apple~CloudDocs"

SM = 900      # lange zijde rasterfoto
LG = 2560     # lange zijde grote weergave + download
OG = (1200, 630)

RATING_RE = re.compile(r"\((\d?)\*\)")
NUM_RE = re.compile(r"-(\d+)(?:\(\d?\*\))?\.jpe?g$", re.I)
XMP_RATING_RE = re.compile(rb'xmp:Rating(?:="|>)(-?\d)')

MONTHS = ["januari", "februari", "maart", "april", "mei", "juni", "juli",
          "augustus", "september", "oktober", "november", "december"]
DAYS = ["maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag", "zondag"]


# ---------------------------------------------------------------- helpers
def load_json(p, default):
    return json.loads(p.read_text("utf-8")) if p.exists() else default


def save_json(p, data):
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", "utf-8")


def slugify(s):
    s = re.sub(r"([a-z])([A-Z])", r"\1 \2", s)
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


def split_camel(s):
    return re.sub(r"([a-z])([A-Z])", r"\1 \2", s).replace("_", " ").strip()


def long_date(d):
    return f"{d.day} {MONTHS[d.month - 1]} {d.year}"


def day_label(d):
    return f"{DAYS[d.weekday()].capitalize()} {d.day} {MONTHS[d.month - 1]}"


def date_range_label(a, b):
    if a == b:
        return long_date(a)
    if a.year == b.year and a.month == b.month:
        return f"{a.day}–{b.day} {MONTHS[a.month - 1]} {a.year}"
    if a.year == b.year:
        return f"{a.day} {MONTHS[a.month - 1]} – {b.day} {MONTHS[b.month - 1]} {a.year}"
    return f"{long_date(a)} – {long_date(b)}"


def esc(s):
    return html.escape(str(s or ""), quote=True)


def fotos(n):
    return f"{n}\u00a0foto" + ("" if n == 1 else "'s")


def rating_of(path):
    m = RATING_RE.search(path.name)
    if m:
        return int(m.group(1) or 0)
    with open(path, "rb") as f:
        m = XMP_RATING_RE.search(f.read(256 * 1024))
    return int(m.group(1)) if m else 0


def fmt_exposure(v):
    v = float(v)
    if v <= 0:
        return None
    if v >= 1:
        return f"{v:g} s"
    return f"1/{round(1 / v)} s"


def exif_info(im):
    ex = im.getexif()
    sub = ex.get_ifd(0x8769)
    out = {}
    model = ex.get(272)
    if model:
        out["camera"] = str(model).strip()
    lens = sub.get(0xA434)
    if lens:
        out["lens"] = str(lens).strip()
    parts = []
    fl = sub.get(37386)
    if fl:
        parts.append(f"{float(fl):g} mm")
    fn = sub.get(33437)
    if fn:
        parts.append(f"f/{float(fn):g}")
    et = sub.get(33434)
    if et:
        e = fmt_exposure(et)
        if e:
            parts.append(e)
    iso = sub.get(34855)
    if iso:
        parts.append(f"ISO {iso}")
    if parts:
        out["settings"] = " · ".join(parts)
    taken = sub.get(36867) or ex.get(306)
    if taken:
        try:
            out["taken"] = dt.datetime.strptime(str(taken), "%Y:%m:%d %H:%M:%S").isoformat()
        except ValueError:
            pass
    return out


# ---------------------------------------------------------------- sync
def shot_key(path):
    """Opnamemoment tot op de honderdste seconde: koppelt een nabewerkte versie aan het origineel."""
    from PIL import Image
    try:
        with Image.open(path) as im:
            sub = im.getexif().get_ifd(0x8769)
        return (sub[36867], float("0." + str(sub.get(37521, "0")).strip())) if sub.get(36867) else None
    except (OSError, ValueError):
        return None


def check_kept(slug, old, picked):
    """Likes en gedeelde links hangen aan het fotonummer: stop als een foto verdwijnt of een nummer een andere foto wordt."""
    from PIL import Image
    gone = [pid for pid in old if pid not in picked]
    moved = []
    for pid, (f, _) in picked.items():
        prev = old.get(pid)
        if prev and prev.get("taken") and prev.get("src_mtime") != int(f.stat().st_mtime):
            with Image.open(f) as im:
                if exif_info(im).get("taken") != prev["taken"]:
                    moved.append(pid)
    if gone or moved:
        sys.exit(f"{slug}: gestopt, niets gewijzigd."
                 + (f"\n  verdwenen: {', '.join(gone)}" if gone else "")
                 + (f"\n  andere opnametijd onder hetzelfde nummer: {', '.join(moved)}" if moved else "")
                 + f"\n  Klopt dit? Draai dan: fotosite.py sync {slug} --force")


def sync_album(album, force=False):
    from PIL import Image, ImageOps

    src = ICLOUD / album["source"]
    if not src.is_dir():
        sys.exit(f"Bronmap niet gevonden: {src}")
    slug = album["slug"]
    min_rating = int(album.get("min_rating", 3))
    img_dir = OUT / "img" / slug
    img_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = DATA / f"{slug}.json"
    old = {p["id"]: p for p in load_json(manifest_path, {"photos": []})["photos"]}

    jpgs = lambda d: sorted(p for p in d.iterdir() if p.suffix.lower() in (".jpg", ".jpeg") and not p.name.startswith("."))
    files = jpgs(src)
    # "bewerkt": submap met nabewerkte versies (andere bestandsnaam) → die gebruiken i.p.v. het origineel; id blijft van het origineel
    edits = {}
    for e in jpgs(src / album["bewerkt"]) if album.get("bewerkt") else []:
        k = shot_key(e)
        if not k:
            print(f"  LET OP: bewerking zonder leesbare opnametijd, niet gebruikt: {e.name}")
            continue
        if k in edits:
            print(f"  LET OP: twee bewerkingen van dezelfde foto: {e.name} gebruikt, {edits[k].name} niet")
        edits[k] = e
    picked = {}
    for f in files:
        r = rating_of(f)
        if r < min_rating:
            continue
        m = NUM_RE.search(f.name)
        pid = m.group(1) if m else slugify(f.stem)[:40]
        if edits and (e := edits.pop(shot_key(f), None)):  # pop: één bewerking hoort bij één origineel
            print(f"  bewerkt: {f.name} → {e.name}")
            f = e
        if pid in picked:
            sys.exit(f"{slug}: twee foto's met nummer {pid}: {picked[pid][0].name} en {f.name}. Niets gewijzigd.")
        picked[pid] = (f, r)
    if not force:
        check_kept(slug, old, picked)

    photos = []
    for pid, (f, r) in picked.items():
        sm_p, lg_p = img_dir / f"{pid}-sm.jpg", img_dir / f"{pid}-lg.jpg"
        mtime = int(f.stat().st_mtime)
        prev = old.get(pid)
        if prev and not force and prev.get("src_mtime") == mtime and sm_p.exists() and lg_p.exists():
            prev["rating"] = r
            photos.append(prev)
            continue
        print(f"  verwerken: {f.name}")
        with Image.open(f) as im:
            info = exif_info(im)
            icc = im.info.get("icc_profile")
            im = ImageOps.exif_transpose(im)
            if im.mode != "RGB":
                im = im.convert("RGB")
            lg = im.copy()
            lg.thumbnail((LG, LG), Image.LANCZOS)
            lg.save(lg_p, "JPEG", quality=84, optimize=True, progressive=True, icc_profile=icc)
            sm = lg.copy()
            sm.thumbnail((SM, SM), Image.LANCZOS)
            sm.save(sm_p, "JPEG", quality=80, optimize=True, progressive=True, icc_profile=icc)
        photos.append({
            "id": pid, "file": f.name, "src_mtime": mtime, "rating": r,
            "w": lg.width, "h": lg.height, "sw": sm.width, "sh": sm.height, **info,
        })

    for e in edits.values():
        print(f"  LET OP: bewerking zonder origineel, niet gebruikt: {e.name}")
    photos.sort(key=lambda p: (p.get("taken") or "", int(p["id"]) if p["id"].isdigit() else 0, p["id"]))
    keep = {p["id"] for p in photos}
    for f in img_dir.glob("*.jpg"):
        stem = f.stem.rsplit("-", 1)[0]
        if f.name != "og.jpg" and stem not in keep:
            f.unlink()
    make_og(album, photos, img_dir)
    save_json(manifest_path, {"slug": slug, "photos": photos})
    print(f"{slug}: {len(photos)} foto's (≥{min_rating}★)")


def pick_cover(album, photos):
    if album.get("cover"):
        for p in photos:
            if p["id"] == str(album["cover"]):
                return p
    landscape = [p for p in photos if p["w"] >= p["h"]] or photos
    return max(landscape, key=lambda p: (p["rating"], -photos.index(p)))


def make_og(album, photos, img_dir):
    from PIL import Image, ImageOps
    if not photos:
        return
    cover = pick_cover(album, photos)
    with Image.open(img_dir / f"{cover['id']}-lg.jpg") as im:
        og = ImageOps.fit(im, OG, Image.LANCZOS)
        og.save(img_dir / "og.jpg", "JPEG", quality=78, optimize=True, progressive=True)


# ---------------------------------------------------------------- build
ICON = {
    "search": '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    "chev": '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 4.5 7.5 12l7.5 7.5"/></svg>',
    "chevr": '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4.5 16.5 12 9 19.5"/></svg>',
    "down": '<svg class="lg" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M8 11l4 4 4-4M5 20h14"/></svg>',
    "share": '<svg class="lg" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4M8 8l4-4 4 4M5 13v6h14v-6"/></svg>',
}


def page(site, *, title, description, og_image, url, root, body_class, body, data_json, manifest=None, script="app.js", pal=None):
    pal = pal or site["_pal"]
    full_title = f"{title} · {site['title']}" if title != site["title"] else f"{site['title']} · {site['owner']}"
    return f"""<!doctype html>
<html lang="nl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>{esc(full_title)}</title>
<meta name="description" content="{esc(description)}">
<meta name="robots" content="noindex">
<meta name="theme-color" content="{pal['veld']}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="{esc(site['title'])} · {esc(site['owner'])}">
<meta property="og:title" content="{esc(title)}">
<meta property="og:description" content="{esc(description)}">
<meta property="og:url" content="{esc(url)}">
<meta property="og:image" content="{esc(og_image)}">
<meta property="og:image:width" content="{OG[0]}">
<meta property="og:image:height" content="{OG[1]}">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="{root}assets/icon.svg?v={site['_v']}" type="image/svg+xml">
<link rel="apple-touch-icon" href="{root}assets/icon-180.png?v={site['_v']}">
<link rel="manifest" href="{manifest or (root + 'manifest.webmanifest')}?v={site['_v']}">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="{esc(site['title'])}">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<link rel="stylesheet" href="{root}assets/style.css?v={site['_v']}">
<style>:root{{{";".join(f"--{k}:{v}" for k, v in pal.items())}}}</style>
</head>
<body class="{body_class}">
{body}
<script type="application/json" id="site-data">{json.dumps({"api": site.get("api", ""), "title": site["title"], "owner": site["owner"], "vapid": site.get("vapid", ""), "v": site.get("_v", ""), **{k: site[k] for k in ("reacties", "downloads", "delen", "camera", "tellers") if k in site}}, ensure_ascii=False)}</script>
<script type="application/json" id="page-data">{data_json}</script>
<script src="{root}assets/ververs.js?v={site['_v']}" defer></script>
<script src="{root}assets/{script}?v={site['_v']}" defer></script>
</body>
</html>
"""


def header(site, root, back=False, title=""):
    mid = f'\n    <span class="top-title" aria-hidden="true">{esc(title)}</span>' if title else ""
    if back:
        return f"""<header class="topbar">
  <div class="wrap topbar-in">
    <a class="back" href="{root}">{ICON["chev"]}<span>Albums</span></a>{mid}
  </div>
</header>"""
    return f"""<header class="topbar">
  <div class="wrap topbar-in">
    <a class="brand" href="{root}"><img src="{root}assets/icon.svg?v={site['_v']}" alt="" width="28" height="28"><span>{esc(site['title'])}</span></a>{mid}
  </div>
</header>"""


def footer(site):
    year = dt.date.today().year
    return f"""<footer class="footer"><div class="wrap">
  <p>© {year} {esc(site['owner'])}</p>
</div></footer>"""


def leeftijd(geboren, d):
    """Hoe oud het kindje op deze dag was (site.json "geboren"); None vóór de geboorte."""
    days = (d - geboren).days
    months = (d.year - geboren.year) * 12 + d.month - geboren.month - (d.day < geboren.day)
    if days < 0:
        return None
    if days == 0:
        return "net geboren"
    if days < 14:
        return f"{days} dag{'en' if days != 1 else ''} oud"
    if months < 3:
        return f"{days // 7} weken oud"
    return f"{months} maanden oud" if months < 24 else f"{months // 12} jaar oud"


def rows_phone(ars, target=4 / 7):
    """Rijen voor de telefoon (site.json "ritme"): beste verdeling waarbij elke rij de breedte vult.
    target = gewenste rijhoogte en .011 = tussenruimte, t.o.v. de breedte; een staande foto staat alleen als het niet anders kan."""
    best, cut = [0.0], [0]
    for j in range(1, len(ars) + 1):
        opts = []
        for i in range(max(0, j - 4), j):
            cost = (j - i) * abs(math.log((1 - .011 * (j - i - 1)) / sum(ars[i:j]) / target)) + .05 + (9 if j - i == 1 and ars[i] < 1 else 0)
            opts.append((best[i] + cost, i))
        b, i = min(opts)
        best.append(b)
        cut.append(i)
    rows, j = [], len(ars)
    while j:
        rows.insert(0, j - cut[j])
        j = cut[j]
    return rows


def gastenboek(site):
    return bool(site.get("gastenboek") and site.get("api") and site.get("reacties") is not False)


def album_meta(album, photos):
    dates = sorted({dt.date.fromisoformat(p["taken"][:10]) for p in photos if p.get("taken")})
    if not dates:
        d = dt.date.fromisoformat(album["slug"][:10])
        dates = [d]
    return dates[0], dates[-1]


def json_for_script(obj):
    return json.dumps(obj, ensure_ascii=False).replace("</", "<\\/")


def build():
    site = load_json(SITE, {})
    site["_v"] = dt.datetime.now().strftime("%Y%m%d%H%M")
    base = site["base_url"].rstrip("/") + "/"
    catalog = load_json(CATALOG, [])
    albums = []
    for a in catalog:
        man = load_json(DATA / f"{a['slug']}.json", None)
        if not man or not man["photos"]:
            print(f"  overgeslagen (nog niet gesynct): {a['slug']}")
            continue
        photos = man["photos"]
        detfile = load_json(DETS / f"{a['slug']}.json", {"fotos": {}})
        dets, same = detfile.get("fotos", {}), detfile.get("zelfde_vondst", {})
        for p in photos:
            p.pop("sp", None)
            if p["id"] in dets:
                p["sp"] = dets[p["id"]]
            elif same.get(p["id"]) in dets:
                p["sp"] = {**dets[same[p["id"]]], "via": same[p["id"]]}
            if p.get("sp", {}).get("verborgen"):
                p.pop("sp")
        first, last = album_meta(a, photos)
        cover = pick_cover(a, photos)
        albums.append({**a, "photos": photos, "first": first, "last": last, "cover_p": cover,
                       "date_label": date_range_label(first, last)})
    albums.sort(key=lambda a: a["first"], reverse=True)

    # assets
    (OUT / "assets").mkdir(parents=True, exist_ok=True)
    for f in (SRC / "assets").iterdir():
        if f.is_file():
            shutil.copy2(f, OUT / "assets" / f.name)
    for f in (ROOT / "assets").glob("*") if ROOT != CODE else []:  # tweede site: eigen logo e.d. over de gedeelde assets
        shutil.copy2(f, OUT / "assets" / f.name)
    (OUT / ".nojekyll").write_text("")
    if site.get("noindex"):  # niet in zoekmachines (Cloudflare Pages leest _headers)
        (OUT / "robots.txt").write_text("User-agent: *\nDisallow: /\n")
        (OUT / "_headers").write_text("/*\n  X-Robots-Tag: noindex, nofollow\n")

    # homepage, beheer en 404 kleuren mee met het nieuwste album
    site["_pal"] = palette(albums[0]["slug"], albums[0]["cover_p"]["id"]) if albums else palette("", "")
    # album pages
    live = set()
    for i, a in enumerate(albums):
        newer = albums[i - 1] if i > 0 else None
        older = albums[i + 1] if i + 1 < len(albums) else None
        write_album(site, base, a, newer, older)
        live.add(a["slug"])
    for d in (OUT / "album").glob("*") if (OUT / "album").exists() else []:
        if d.is_dir() and d.name not in live:
            shutil.rmtree(d)
    for d in (OUT / "img").glob("*") if (OUT / "img").exists() else []:
        if d.is_dir() and d.name not in live:
            shutil.rmtree(d)
    write_home(site, base, albums)
    write_pwa(site, base)
    save_json(OUT / "albums.json", {x["slug"]: x["title"] for x in albums})  # gebruikt door worker voor meldingen
    save_json(OUT / "versie.json", {"v": site["_v"]})  # pagina's verversen zichzelf als er een nieuwere versie is
    save_json(OUT / "fotonamen.json", {f"{x['slug']}/{p['id']}": (p["sp"].get("nl") or p["sp"]["sci"]) if p.get("sp") else f"Foto {i}"
                                       for x in albums for i, p in enumerate(x["photos"], 1)
                                       if p.get("sp") or not p["id"].isdigit()}  # soortnamen in meldingen
              | ({f"{x['slug']}/gastenboek": "Gastenboek" for x in albums} if gastenboek(site) else {}))
    write_404(site, base)
    print(f"Gebouwd: {len(albums)} album(s) → {OUT}")


def oklch_hex(L, C, H):
    """OKLCH naar #rrggbb: gelijke L oogt even licht bij elke kleur, dus het contrast klopt altijd."""
    a, b = C * math.cos(math.radians(H)), C * math.sin(math.radians(H))
    l, m, s = (L + .3963377774 * a + .2158037573 * b) ** 3, (L - .1055613458 * a - .0638541728 * b) ** 3, (L - .0894841775 * a - 1.291485548 * b) ** 3
    rgb = (4.0767416621 * l - 3.3077115913 * m + .2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s, -.0041960863 * l - .7034186147 * m + 1.707614701 * s)
    return "#" + "".join("%02x" % round(255 * (12.92 * c if c <= .0031308 else 1.055 * c ** (1 / 2.4) - .055)) for c in (min(1, max(0, x)) for x in rgb))


def hue_of(f):
    """De kleur (0-360) die in een foto het sterkst aanwezig is: felle vlekken tellen zwaarder dan grijs."""
    from PIL import Image
    lin = [c / 255 / 12.92 if c / 255 <= .04045 else ((c / 255 + .055) / 1.055) ** 2.4 for c in range(256)]
    bins = [0.0] * 36
    with Image.open(f) as im:
        px = im.convert("RGB").resize((60, 60)).tobytes()
    for i in range(0, len(px), 3):
        r, g, b = lin[px[i]], lin[px[i + 1]], lin[px[i + 2]]
        l, m, s = ((.4122214708 * r + .5363325363 * g + .0514459929 * b) ** (1 / 3), (.2119034982 * r + .6806995451 * g + .1073969566 * b) ** (1 / 3),
                   (.0883024619 * r + .2817188376 * g + .6299787005 * b) ** (1 / 3))
        x, y = 1.9779984951 * l - 2.428592205 * m + .4505937099 * s, .0259040371 * l + .7827717662 * m - .808675766 * s
        bins[int(math.degrees(math.atan2(y, x)) % 360 // 10) % 36] += math.hypot(x, y)
    best = max(range(36), key=lambda i: bins[i - 1] + 2 * bins[i] + bins[(i + 1) % 36])
    return best * 10 + 5


_pals = {}


def palette(slug, pid):
    """Kleuren van een pagina, afgeleid van de omslagfoto: het album kleurt mee met zijn foto's."""
    f = OUT / "img" / slug / f"{pid}-sm.jpg"
    if str(f) not in _pals:
        try:
            h = hue_of(f)
        except OSError:
            h = 135
        if 260 <= h < 340:
            h = 255  # paars wordt leiblauw
        # g = ondergrond en tekst: altijd dezelfde warme steenkleur; c = titelvlak, links en naamrondjes: de foto
        g, c = (lambda L, C: oklch_hex(L, C, 90)), (lambda L, C: oklch_hex(L, C, h))
        ink, dark = g(.25, .02), g(.19, .012)
        rgb = lambda x: ", ".join(str(int(x[i:i + 2], 16)) for i in (1, 3, 5))
        _pals[str(f)] = {"paper": g(.925, .013), "sheet": g(.972, .007), "paper-2": g(.885, .017), "sand": g(.83, .026), "ink": ink, "ink-2": g(.42, .024), "ink-3": g(.47, .024),
                         "line": g(.6, .028), "bos": c(.85, .055), "bos-ink": c(.37, .08), "water": c(.4, .09), "dark": dark, "dark-ink": g(.95, .01),
                         "veld": c(.38, .078), "veld-ink": c(.96, .022), "veld-2": c(.86, .045), "ink-rgb": rgb(ink), "dark-rgb": rgb(dark)}
    return _pals[str(f)]


_tints = {}


def tint(slug, pid):
    """Gemiddelde kleur van een foto: vult het vlak zolang de foto nog laadt (of niet laadt)."""
    f = OUT / "img" / slug / f"{pid}-sm.jpg"
    key = (str(f), f.stat().st_mtime if f.exists() else 0)
    if key not in _tints:
        from PIL import Image
        try:
            with Image.open(f) as im:
                _tints[key] = "#%02x%02x%02x" % im.convert("RGB").resize((1, 1), Image.LANCZOS).getpixel((0, 0))
        except OSError:
            _tints[key] = "var(--paper-2)"  # foto (nog) niet gemaakt: gewoon de linnenkleur
    return _tints[key]



ZON = '<svg class="zon" viewBox="0 0 64 64" aria-hidden="true"><clipPath id="zon-c"><rect width="64" height="64" rx="15"/></clipPath><g clip-path="url(#zon-c)"><rect width="64" height="64" fill="#f3ece0"/><rect class="zon-gloed" width="64" height="64" fill="#f2d5b8"/><g transform="translate(0 -4)"><circle class="zon-bol" cx="38" cy="35" r="12" fill="#a84a28"/><path d="M0 40C12 31 22 31 32 37S52 40 64 32V68H0Z" fill="#9fae7e"/><path d="M6 43.5C15 38 23 37.5 31 41.5M40 44C47 42.5 54 40.5 60 37" fill="none" stroke="#2b2520" stroke-opacity=".3" stroke-width="1.1" stroke-linecap="round"/><path d="M0 51C14 44 27 45 40 50S57 52 64 48V68H0Z" fill="#405a2c"/></g></g></svg>'

def card(a, root):
    c = a["cover_p"]
    img = f"{root}img/{a['slug']}/{c['id']}-sm.jpg"
    search = " ".join([a["title"], a.get("place", ""), a.get("category", ""), a["date_label"], a.get("description", "")]
                      + [f"{p['sp'].get('nl', '')} {p['sp']['sci']}" for p in a["photos"] if p.get("sp")])
    search = unicodedata.normalize("NFKD", search.lower()).encode("ascii", "ignore").decode()
    # per foto met een soortnaam: [zoektekst, foto-id, naam] zodat zoeken kan zeggen welke foto's het zijn
    plain = lambda t: unicodedata.normalize("NFKD", t.lower()).encode("ascii", "ignore").decode()
    sp = [[plain(f"{p['sp'].get('nl', '')} {p['sp']['sci']}"), p["id"], (p["sp"].get("nl") or p["sp"]["sci"]).capitalize() if p["sp"].get("nl") else p["sp"]["sci"]]
          for p in a["photos"] if p.get("sp")]
    return f"""<a class="card" href="{root}album/{a['slug']}/" data-cat="{esc(a.get('category', ''))}" data-search="{esc(search)}" data-sp="{esc(json.dumps(sp, ensure_ascii=False))}">
  <span class="card-hit" hidden></span>
  <img src="{img}" alt="" loading="lazy" decoding="async" width="{c['sw']}" height="{c['sh']}" style="--c:{tint(a['slug'], c['id'])}">
  <h3 class="card-title">{esc(a['title'])}</h3>
  {f'<span class="card-place">{esc(a["place"])}</span>' if a.get("place") else ""}
  <span class="card-date">{esc(a['date_label'])}</span>
  <span class="card-count">{fotos(len(a['photos']))}</span>
</a>"""


def write_home(site, base, albums):
    root = ""
    body = [header(site, root)]
    if len(albums) == 1:  # één album: de homepage is alleen een extra tik, dus meteen door (bij album twee komt hij vanzelf terug)
        body.insert(0, f'<script>location.replace("album/{albums[0]["slug"]}/" + location.hash)</script>')
    total = sum(len(a["photos"]) for a in albums)
    if albums:
        h = albums[0]
        c = h["cover_p"]
        meta = ", ".join(f"<span>{esc(x)}</span>" for x in [h.get("place"), h["date_label"]] if x)
        body.append(f"""<section class="hero">
  <a class="hero-link" href="album/{h['slug']}/" aria-label="Bekijk album {esc(h['title'])}">
    <img src="img/{h['slug']}/{c['id']}-lg.jpg" alt="" width="{c['w']}" height="{c['h']}" fetchpriority="high" style="background:{tint(h['slug'], c['id'])}">
    <div class="hero-shade"></div>
    <div class="wrap hero-text">
      <h1>{esc(h['title'])}</h1>
      <p class="hero-meta">{meta}</p>
      <span class="cta">Bekijk de {fotos(len(h['photos']))}</span>
    </div>
  </a>
</section>""")
    cats = sorted({a.get("category", "") for a in albums if a.get("category")})
    years = sorted({a["first"].year for a in albums}, reverse=True)
    chips = "".join(f'<button class="chip" type="button" data-cat="{esc(c)}" aria-pressed="false">{esc(c)}</button>' for c in cats)
    # filter pas tonen als er iets te kiezen is
    segmented = (f'<div class="segmented" role="group" aria-label="Filter op soort">'
                 f'<button class="chip" type="button" data-cat="" aria-pressed="true">Alles</button>{chips}</div>') if len(cats) > 1 else ""
    yearnav = ""
    if len(years) > 1:
        yearnav = '<nav class="years" aria-label="Spring naar jaar">' + "".join(
            f'<a href="#jaar-{y}">{y}</a>' for y in years) + "</nav>"
    body.append("" if len(albums) == 1 else f"""<main class="wrap home">
  <div class="home-head">
    <div>
      <h2 class="large-title">Albums</h2>
      <p class="subtitle">{len(albums)} album{'s' if len(albums) != 1 else ''}, {fotos(total)}</p>
    </div>
    {yearnav}
  </div>
  <div class="toolbar">
    {segmented}
    <label class="search">{ICON['search']}<input id="search" type="search" placeholder="Zoek album, plek of soort" aria-label="Zoek album, plek of soort" autocomplete="off"></label>
  </div>""")
    zoek = "Zoek album" + (", plek" if any(a.get("place") for a in albums) else "") + (" of soort" if any(p.get("sp") for a in albums for p in a["photos"]) else "")
    body[-1] = body[-1].replace("Zoek album, plek of soort", zoek)
    for y in [] if len(albums) == 1 else years:
        ys = [a for a in albums if a["first"].year == y]
        cards = "\n".join(card(a, root) for a in ys)
        # het nieuwste jaar groot, oudere jaren als korte lijst: met veel albums blijft de pagina te overzien
        body.append(f"""  <section class="year{' compact' if y != years[0] else ''}" id="jaar-{y}">
    <h2 class="year-h">{y}</h2>
    <div class="cards">{cards}</div>
  </section>""")
    if len(albums) != 1:
        body.append('  <div id="empty" class="empty" hidden><p>Geen albums gevonden.</p><button class="btn" type="button" id="clear">Wis zoekopdracht</button></div>\n</main>')
    body.append(footer(site))
    og = f"{base}img/{albums[0]['slug']}/og.jpg" if albums else ""
    out = page(site, title=site["title"], description=site.get("tagline", ""), og_image=og, url=base, root=root,
               body_class="page-home", body="\n".join(body), data_json="{}")
    (OUT / "index.html").write_text(out, "utf-8")


def tile_alt(p, i, n):
    sp = p.get("sp")
    if not sp:
        return f"Foto {i} van {n}"
    name = sp.get("nl") or sp["sci"]
    return f"Foto {i} van {n}: {name[:1].upper() + name[1:]}"


def write_album(site, base, a, newer, older):
    root = "../../"
    slug = a["slug"]
    photos = a["photos"]
    url = f"{base}album/{slug}/"
    # groepeer per dag als het album meerdere dagen beslaat
    groups = {}
    for p in photos:
        d = p.get("taken", "")[:10] or "?"
        groups.setdefault(d, []).append(p)
    multi = len(groups) > 1

    sections = []
    for n, (d, ps) in enumerate(groups.items(), 1):
        tiles = []
        ars = [p["sw"] / p["sh"] for p in ps]
        phone = []  # per foto: deel van de rijbreedte en aantal foto's in die rij
        for k in rows_phone(ars) if site.get("ritme") else []:
            row = ars[len(phone):len(phone) + k]
            phone += [f";--m:{x / sum(row):.4f};--n:{k}" for x in row]
        for p, ar, m in zip(ps, ars, phone or [""] * len(ps)):
            tiles.append(
                f'<a class="tile" href="#{p["id"]}" data-id="{p["id"]}" style="--ar:{ar:.4f};flex-grow:{ar * 100:.2f}{m};--c:{tint(slug, p["id"])}">'
                f'<img src="{root}img/{slug}/{p["id"]}-sm.jpg" alt="{esc(tile_alt(p, photos.index(p) + 1, len(photos)))}" loading="lazy" decoding="async" '
                f'width="{p["sw"]}" height="{p["sh"]}"><span class="badges"></span></a>')
        head = ""
        if multi and d != "?":
            dd = dt.date.fromisoformat(d)
            head = f'<h2 class="day-h">{esc(day_label(dd))}<small>{fotos(len(ps))}</small></h2>'
        sections.append(f'<section class="day">{head}<div class="grid{" ritme" if site.get("ritme") else ""}">{"".join(tiles)}</div></section>')

    def nav_card(x, label, icon):
        if not x:
            return "<span></span>"
        c = x["cover_p"]
        return (f'<a class="nav-card" href="{root}album/{x["slug"]}/">{ICON[icon]}'
                f'<img src="{root}img/{x["slug"]}/{c["id"]}-sm.jpg" alt="" loading="lazy" style="--c:{tint(x["slug"], c["id"])}">'
                f'<span><small>{label}</small><b>{esc(x["title"])}</b><em>{esc(x["date_label"])}</em></span></a>')

    nsp = len({p["sp"]["sci"] for p in photos if p.get("sp") and p["sp"].get("niveau", "Soort") in ("Soort", "Soortgroep")})
    oud = leeftijd(dt.date.fromisoformat(site["geboren"]), a["first"]) if site.get("geboren") else None
    # twee gewone regels: waar en wanneer, en wat erin zit
    van = "" if site.get("afzender") is False else f' van {esc(site["owner"].split(" ")[0])}'
    waar = ", ".join(f"<span>{esc(x)}</span>" for x in [a.get("place"), a["date_label"], oud] if x)
    facts = [f"<span>{fotos(len(photos))}{van}</span>", (f'<button class="sp-link" type="button" aria-expanded="false" aria-controls="veldgids">{nsp}\u00a0soort{"en" if nsp != 1 else ""}</button>') if nsp else ""]
    # veldgids: elke soort één keer, met de eerste foto ervan; tik = die foto groot
    gids = {}
    for p in photos:
        sp = p.get("sp")
        if sp and sp.get("niveau", "Soort") in ("Soort", "Soortgroep"):
            gids.setdefault(sp["sci"], [sp, p, 0])[2] += 1
    rows = sorted(gids.values(), key=lambda g: (g[0].get("nl") or g[0]["sci"]).lower())
    def gids_row(sp, p, n):
        name = sp.get("nl") or sp["sci"]
        sci = f"<i>{esc(sp['sci'])}</i>" if sp.get("nl") else ""
        return (f'<li><a href="#{p["id"]}" data-id="{p["id"]}"><img src="{root}img/{slug}/{p["id"]}-sm.jpg" alt="" loading="lazy" style="--c:{tint(slug, p["id"])}">'
                f'<span><b>{esc(name[:1].upper() + name[1:])}</b>{sci}</span><small>{fotos(n)}</small></a></li>')
    veldgids = ('<section id="veldgids" class="veldgids" hidden><h2>Soorten in dit album</h2><ul>'
                + "".join(gids_row(*g) for g in rows) + "</ul></section>") if rows else ""
    facts = f"{waar}<br>" + ", ".join(x for x in facts if x)
    desc = f'<p class="lead">{esc(a["description"])}</p>' if a.get("description") else ""
    slot = f'<p class="lead slot">{esc(site["slot"])}</p>' if site.get("slot") else ""
    # einde van het album; app.js vult ze en laat ze pas zien als er iets te tonen is
    favs = f"""<section id="favorieten" class="end-block" hidden><h2>Jouw favorieten</h2><div class="fotos"></div>
    <button class="btn" type="button">{ICON["down"]}<span>Sla ze op</span></button></section>""" if site.get("favorieten") else ""
    guest = """<section id="gastenboek" class="end-block" hidden><h2>Laat iets liefs achter</h2>
    <p>Een berichtje bij het hele album. Iedereen met de link kan het lezen.</p>
    <ol class="lb-comments"></ol><p class="lb-note" role="status"></p>
    <form class="lb-form" autocomplete="on"><input class="hp" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">
      <textarea name="text" rows="2" maxlength="1000" placeholder="Schrijf een berichtje…" aria-label="Berichtje" required></textarea>
      <div class="row"><input name="name" maxlength="40" placeholder="Je naam" aria-label="Je naam" autocomplete="given-name" required><button type="submit">Plaatsen</button></div>
    </form></section>""" if gastenboek(site) else ""
    nav = f'<nav class="album-nav" aria-label="Andere albums">{nav_card(newer, "Nieuwer album", "chev")}{nav_card(older, "Ouder album", "chevr")}</nav>' if newer or older else ""
    # afsluiting: het album doorsturen (het hoofdkanaal is WhatsApp) en terug naar het overzicht
    share = "" if site.get("delen") is False else f'<button class="btn" type="button" id="share-album">{ICON["share"]}Stuur dit album door</button>'
    alle = f'<a class="btn quiet" href="{root}">Alle albums</a>' if newer or older else ""
    # afsluiting: de zon van het logo gaat onder (app.js zet "set" zodra dit in beeld komt)
    end = (f'<section class="album-end">{ZON}<p>Dat waren alle {fotos(len(photos))}</p>'
           f'<div class="end-actions">{share}{alle}</div></section>') if share or alle else ""
    body = f"""{header(site, root, back=bool(newer or older), title=a["title"])}
<main class="wrap album">
  <header class="album-head">
    <h1>{esc(a['title'])}</h1>
    <p class="facts">{facts}</p>
    {desc}
    <p class="album-stats" hidden></p>
  </header>
  {veldgids}
  {''.join(sections)}
  {slot}
  {favs}
  {guest}
  {end}
  {nav}
</main>
{footer(site)}"""
    data = {
        "slug": slug, "title": a["title"], "date": a["date_label"], "url": url,
        "photos": [{k: p[k] for k in ("id", "w", "h", "taken", "sp") + (("camera", "lens", "settings") if site.get("camera", True) else ()) if p.get(k)} for p in photos],
        "dl": f"{a['first'].isoformat()}_{re.sub(r'[^A-Za-z0-9]+', '', a['title'].title())}",
    }
    descr = ", ".join(x for x in [a.get("place"), a["date_label"], fotos(len(photos))] if x)
    out = page(site, title=a["title"], description=descr, og_image=f"{base}img/{slug}/og.jpg", url=url, root=root,
               pal=palette(slug, a["cover_p"]["id"]), body_class="page-album", body=body, data_json=json_for_script(data))
    d = OUT / "album" / slug
    d.mkdir(parents=True, exist_ok=True)
    (d / "index.html").write_text(out, "utf-8")


def write_pwa(site, base):
    shutil.copy2(SRC / "sw.js", OUT / "sw.js")
    icons = [{"src": f"assets/icon-{n}.png?v={site['_v']}", "sizes": f"{n}x{n}", "type": "image/png"} for n in (192, 512)]
    save_json(OUT / "manifest.webmanifest", {
        "id": "./", "name": f"{site['title']} · {site['owner']}", "short_name": site["title"], "lang": "nl",
        "start_url": "./", "scope": "./", "display": "standalone",
        "background_color": site["_pal"]["paper"], "theme_color": site["_pal"]["veld"], "icons": icons})
    d = OUT / "beheer"
    d.mkdir(parents=True, exist_ok=True)
    save_json(d / "manifest.webmanifest", {
        "id": "./beheer/", "name": f"{site['title']} beheer", "short_name": site["title"], "lang": "nl",
        # start op de beheerpagina: een nieuw geïnstalleerde app moet eerst kunnen koppelen;
        # gekoppeld stuurt beheer.js bij het opstarten zelf door naar de albums
        "start_url": "./", "scope": "../", "display": "standalone",
        "background_color": site["_pal"]["paper"], "theme_color": site["_pal"]["veld"],
        "icons": [{**i, "src": "../" + i["src"]} for i in icons]})
    body = f"""{header(site, "../", back=True)}
<main class="wrap owner">
  <header class="owner-head"><h1>Beheer</h1><button class="back" id="refresh" type="button" onclick="location.reload()">Vernieuwen</button></header>
  <section id="setup" class="owner-card setup"></section>
  <section id="dash" hidden></section>
</main>"""
    out = page(site, title="Beheer", description="", og_image="", url=base + "beheer/", root="../", body_class="page-owner",
               body=body, data_json="{}", manifest="manifest.webmanifest", script="beheer.js")
    (d / "index.html").write_text(out, "utf-8")


def write_404(site, base):
    body = f"""{header(site, base)}
<main class="wrap notfound"><h1>Deze pagina bestaat niet (meer)</h1><p><a class="btn" href="{base}">Naar de albums</a></p></main>"""
    out = page(site, title="Niet gevonden", description="", og_image="", url=base, root=base, body_class="page-404",
               body=body, data_json="{}")
    (OUT / "404.html").write_text(out, "utf-8")


# ---------------------------------------------------------------- cli
def cmd_add(args):
    catalog = load_json(CATALOG, [])
    src = args.folder
    p = Path(src)
    if p.is_absolute():
        src = str(p.relative_to(ICLOUD))
    name = Path(src).name
    m = re.match(r"(\d{4})[.\-_](\d{2})[.\-_](\d{2})[_ -]?(.*)", name)
    date = f"{m.group(1)}-{m.group(2)}-{m.group(3)}" if m else dt.date.today().isoformat()
    rest = m.group(4) if m else name
    title = args.title or split_camel(rest)
    slug = args.slug or f"{date}-{slugify(title)}"
    if any(a["slug"] == slug for a in catalog):
        sys.exit(f"Album bestaat al: {slug}")
    album = {"slug": slug, "source": src, "title": title, "place": args.place or "", "category": args.category or "",
             "description": args.description or "", "min_rating": args.min_rating, "cover": args.cover}
    sync_album(album)  # eerst de foto's: bij een fout in de mapnaam komt het album niet in de lijst
    save_json(CATALOG, catalog + [album])
    build()


def lookup_species(sci):
    """Nederlandse naam + soortpagina via de openbare zoekfunctie van waarneming.nl."""
    import urllib.parse
    import urllib.request
    base = re.sub(r"\s+(sl|s\.l\.)\b.*$", "", sci).strip()
    genus_only = base.endswith(" spec.") or base.endswith(" sp.")
    q = base.replace(" spec.", "").replace(" sp.", "")
    if genus_only:
        return {}  # de zoekfunctie kent geen geslachten; geen gok doen
    req = urllib.request.Request(
        "https://waarneming.nl/api/v1/species/search/?" + urllib.parse.urlencode({"q": q}),
        headers={"Accept-Language": "nl", "User-Agent": "Fotoalbum (persoonlijk)"})
    with urllib.request.urlopen(req, timeout=20) as r:
        res = json.load(r).get("results", [])
    hit = next((x for x in res if x.get("scientific_name", "").lower() == q.lower()), None)
    if not hit:
        return {}
    nl = hit.get("name") or ""
    if nl.lower() == hit.get("scientific_name", "").lower():
        nl = ""
    return {"nl": nl, "url": hit.get("permalink", ""), "group": hit.get("group_name", "")}


def cmd_determinaties(args):
    """iNaturalist-lijst (tab-gescheiden): Foto | Wetenschappelijke naam | Nederlandse naam | Status iNaturalist.
    Foto mag een reeks zijn (15-17). Vervangt de namen; 'zelfde_vondst' blijft staan."""
    path = DETS / f"{args.slug}.json"
    out = load_json(path, {"bron": "", "fotos": {}})
    old = out.get("fotos", {})
    fotos, n = {}, 0
    levels = {"geslacht": "Geslacht", "familie": "Familie", "orde": "Orde", "klasse": "Klasse"}
    for line in Path(args.lijst).read_text(encoding="utf-8").splitlines():
        cols = [c.strip() for c in line.split("\t")]
        if len(cols) < 4 or not re.match(r"^\d+(-\d+)?$", cols[0]):
            continue
        rng, sci, nl, status = cols[:4]
        a, _, b = rng.partition("-")
        ids = [str(i) for i in range(int(a), int(b or a) + 1)]
        niveau = "Soort"
        m = re.match(r"^(.*?)\s*\((\w+)\)$", sci)
        if m and m.group(2).lower() in levels:
            sci, niveau = m.group(1), levels[m.group(2).lower()]
        elif m:  # bv. "Spinnenweb (Araneae)": geen soort, alleen een groep
            sci, niveau = m.group(2), "Groep"
        elif " sectie " in sci:
            niveau = "Sectie"
        nl = "" if nl in ("-", "–") else nl
        removed = status.lower().startswith("verwijderd")
        url = ""
        if niveau == "Soort" and not removed:
            prev = old.get(ids[0], {})
            if prev.get("url") and prev.get("niveau") in ("Soort", "Soortgroep"):
                url = prev["url"]  # zelfde vondst, zelfde soortpagina (ook als de wetenschappelijke naam vernieuwd is)
            else:
                url = lookup_species(sci).get("url", "")
        for pid in ids:
            fotos[pid] = {"sci": sci, "nl": nl, "url": url, "niveau": niveau, "bron": "iNaturalist", "status": status,
                          "zeker": status.lower() == "research grade"}
            if removed:
                fotos[pid]["verborgen"] = True
            n += 1
            print(f"  foto {pid}: {nl or sci} ({niveau}, {status}){'' if url or niveau != 'Soort' or removed else ' – geen soortpagina gevonden'}")
    gone = sorted(set(old) - set(fotos), key=int)
    if gone:
        print(f"  niet meer in de lijst, naam vervalt: {', '.join(gone)}")
    out["bron"] = f"iNaturalist ({Path(args.lijst).name})"
    out["fotos"] = fotos
    save_json(path, out)
    print(f"{n} determinaties opgeslagen voor {args.slug}")


def cmd_sync(args):
    for a in load_json(CATALOG, []):
        if not args.slug or a["slug"] == args.slug:
            sync_album(a, force=args.force)


def access_protected(url):
    """True als Cloudflare Access de pagina afschermt (bezoeker zonder login wordt naar de inlog gestuurd)."""
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *a, **k):
            return None
    try:
        urllib.request.build_opener(NoRedirect).open(url, timeout=15)
        return False  # gewoon bereikbaar = niet afgeschermd
    except urllib.error.HTTPError as e:
        return e.code in (301, 302, 303, 307) and "cloudflareaccess.com" in (e.headers.get("Location") or "")
    except OSError:
        return False


def publish_cloudflare(site, args):
    """Tweede site als statische Cloudflare Worker (wrangler.jsonc in ROOT); met Access-controle tenzij 'geheime link'."""
    guarded = site.get("afscherming") != "geheime link"  # Glenn 04-12: voorlopig iedereen met de link
    if guarded and not access_protected(site["base_url"]):
        sys.exit("NIET gepubliceerd: niet afgeschermd door Cloudflare Access: " + site["base_url"])
    if not (ROOT / "wrangler.jsonc").exists():
        sys.exit(f"Geen wrangler.jsonc in {ROOT}")  # zonder config gokt wrangler zelf wat het uploadt
    subprocess.run([str(CODE / "worker/node_modules/.bin/wrangler"), "deploy", "--message", args.message], cwd=ROOT, check=True)
    if guarded and not access_protected(site["base_url"]):
        sys.exit("LET OP: na publiceren is de site niet afgeschermd. Direct controleren!")
    print(f"Gepubliceerd naar Cloudflare ({'afgeschermd' if guarded else 'alleen met de link'}): {site['base_url']}")


def cmd_publish(args):
    cmd_sync(argparse.Namespace(slug=None, force=False))
    build()
    site = load_json(SITE, {})
    if (ROOT / "wrangler.jsonc").exists():
        return publish_cloudflare(site, args)
    # alleen de site zelf: code en losse bestanden gaan nooit ongezien mee naar de openbare repo
    paths = ["--", "docs", "data", "albums.json", "site.json"]
    subprocess.run(["git", "add", "-A", *paths], cwd=ROOT, check=True)
    rest = subprocess.run(["git", "status", "--short", "--", ".", *(f":!{p}" for p in paths[1:])], cwd=ROOT, capture_output=True, text=True).stdout
    if rest:
        print("LET OP: niet meegestuurd, apart committen:\n" + rest.rstrip())
    if subprocess.run(["git", "diff", "--cached", "--quiet", *paths], cwd=ROOT).returncode == 0:
        print("Niets nieuws om te publiceren.")
        return
    subprocess.run(["git", "commit", "-q", "-m", args.message, *paths], cwd=ROOT, check=True)
    subprocess.run(["git", "push", "-q"], cwd=ROOT, check=True)
    print("Gepubliceerd. GitHub Pages is binnen ~1 minuut bijgewerkt.")


def main():
    ap = argparse.ArgumentParser(description="Fotoalbum-generator")
    sp = ap.add_subparsers(dest="cmd", required=True)
    a = sp.add_parser("add")
    a.add_argument("folder")
    a.add_argument("--title")
    a.add_argument("--place")
    a.add_argument("--category")
    a.add_argument("--description")
    a.add_argument("--slug")
    a.add_argument("--cover")
    a.add_argument("--min-rating", type=int, default=3)
    dp = sp.add_parser("determinaties")
    dp.add_argument("slug")
    dp.add_argument("lijst")
    s = sp.add_parser("sync")
    s.add_argument("slug", nargs="?")
    s.add_argument("--force", action="store_true")
    sp.add_parser("build")
    sv = sp.add_parser("serve")
    sv.add_argument("--port", type=int, default=8765)
    pb = sp.add_parser("publish")
    pb.add_argument("-m", "--message", default="Fotoalbum bijgewerkt")
    args = ap.parse_args()
    if args.cmd == "add":
        cmd_add(args)
    elif args.cmd == "sync":
        cmd_sync(args)
    elif args.cmd == "determinaties":
        cmd_determinaties(args)
    elif args.cmd == "build":
        build()
    elif args.cmd == "serve":
        from devserver import serve
        serve(OUT, args.port, ROOT)
    elif args.cmd == "publish":
        cmd_publish(args)


if __name__ == "__main__":
    main()
