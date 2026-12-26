/* Fotoalbum — beheerpagina: meldingen koppelen + overzicht likes/reacties (alleen voor Glenn). */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* privémodus */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* */ } },
  };
  const SITE = JSON.parse($("#site-data").textContent);
  const ACTS = [["like", "liket"], SITE.reacties !== false && ["reactie", "reageert"], SITE.downloads && ["download", "downloadt"]].filter(Boolean);
  const listNl = (xs, last) => xs.length > 1 ? `${xs.slice(0, -1).join(", ")} ${last} ${xs.at(-1)}` : xs[0];
  const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
  const API = (LOCAL ? "/api" : (SITE.api || "")).replace(/\/$/, "");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ub64 = (s) => { s = s.replace(/-/g, "+").replace(/_/g, "/"); s += "=".repeat((4 - (s.length % 4)) % 4); return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); };
  let token = store.get("fa_owner"), expired = false;
  // knop tijdens een verzoek: uit en "Bezig…", zodat dubbel tikken niets doet
  async function busy(btn, fn) {
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = "Bezig…";
    try { await fn(); } finally { if (btn.isConnected) { btn.disabled = false; btn.textContent = label; } }
  }

  // Beginscherm-app: bij het opstarten naar de albums gaan; beheer open je via de knop.
  const isStandalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  let started = null;
  try { started = sessionStorage.getItem("fa_started"); sessionStorage.setItem("fa_started", "1"); } catch (e) { started = "1"; }
  if (isStandalone && !started && token && !document.referrer && !location.hash) { location.replace("../"); return; }

  const prevSeen = Number(store.get("fa_seen")) || 0;

  async function api(path, opts = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (opts.body) headers["Content-Type"] = "application/json";
    let r;
    try { r = await fetch(API + path, { method: opts.method || "GET", headers, body: opts.body ? JSON.stringify(opts.body) : undefined }); }
    catch (e) { throw new Error("Geen verbinding. Probeer het zo nog eens."); }
    let d = {};
    try { d = await r.json(); } catch (e) { /* */ }
    if (r.status === 401 && token) { expired = true; token = null; store.del("fa_owner"); }
    if (!r.ok) throw new Error(d.error || "Er ging iets mis.");
    return d;
  }

  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const pushOk = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

  async function currentSub() {
    if (!pushOk) return null;
    const reg = await navigator.serviceWorker.getRegistration("../");
    return reg ? reg.pushManager.getSubscription() : null;
  }

  async function renderSetup() {
    const box = $("#setup");
    const sub = await currentSub();
    box.classList.remove("quiet");
    $("#refresh").hidden = !token; // vernieuwen heeft pas zin als er een overzicht is
    if (!token) {
      box.innerHTML = `<h2>Koppel dit toestel</h2>
        <p class="muted">${expired ? "De koppeling van dit toestel is verlopen. Vul een nieuwe koppelcode in." : `Deze pagina is alleen voor ${esc((SITE.owner || "de maker").split(" ")[0])}. Vul je koppelcode in.`}</p>
        <form id="pair" class="pair"><input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="6 cijfers" aria-label="Koppelcode" required>
        <button class="btn dark" type="submit">Koppelen</button></form><p class="err" id="err" role="status" aria-live="polite"></p>`;
      $("#pair").addEventListener("submit", async (e) => {
        e.preventDefault();
        const form = e.target;
        busy($("button", form), async () => {
          try {
            const d = await api("/owner/pair", { method: "POST", body: { code: form.code.value, label: navigator.userAgent.slice(0, 80) } });
            token = d.token; expired = false; store.set("fa_owner", token);
            render();
          } catch (err) { $("#err").textContent = err.message; }
        });
      });
      return;
    }
    if (!pushOk && ios && !standalone) {
      box.innerHTML = `<h2>Eerst op je beginscherm</h2>
        <p>Op iPhone werken meldingen alleen vanuit het beginscherm:</p>
        <ol class="steps"><li>Tik onderin Safari op <b>Deel</b> <span class="muted">(vierkant met pijl)</span></li>
        <li>Kies <b>Zet op beginscherm</b> en tik op <b>Voeg toe</b></li>
        <li>Open <b>${esc(SITE.title)}</b> vanaf je beginscherm en tik daar op <b>Meldingen aanzetten</b></li></ol>`;
      return;
    }
    if (!pushOk) {
      box.innerHTML = `<h2>Meldingen</h2><p class="muted">Deze browser ondersteunt geen pushmeldingen.</p>`;
      return;
    }
    if (sub && Notification.permission === "granted") {
      // de Worker kan dit toestel missen (verbinding weg tijdens het aanzetten): elke keer opnieuw aanmelden, dubbel kan niet
      api("/owner/subscribe", { method: "POST", body: { subscription: sub.toJSON() } }).catch(() => {
        const s = $("#setup summary"); // weg als de koppeling verlopen is
        if (s) s.textContent = "Aanmelden voor meldingen lukte niet. Vernieuw de pagina om het nog eens te proberen.";
      });
      // alles staat goed: één rustige regel onderaan, het overzicht staat bovenaan
      box.classList.add("quiet");
      box.innerHTML = `<details><summary><i class="ok" aria-hidden="true"></i>Meldingen staan aan</summary>
        <p class="muted">Je krijgt een melding bij een nieuwe ${listNl(ACTS.map((a) => a[0]), "of")}.</p>
        <p class="quiet-actions"><button class="btn dark" id="test" type="button">Stuur testmelding</button><button class="btn quiet" id="unpair" type="button">Ontkoppel dit toestel</button></p>
        <p class="err" id="err" role="status" aria-live="polite"></p></details>`;
      $("#test").addEventListener("click", (e) => busy(e.currentTarget, async () => {
        try { const d = await api("/owner/test", { method: "POST" }); $("#err").textContent = d.sent ? "Testmelding verstuurd." : "Niet aangekomen: " + (d.errors || []).join(", "); }
        catch (err) { $("#err").textContent = err.message; }
      }));
      $("#unpair").addEventListener("click", async () => {
        if (!confirm("Dit toestel ontkoppelen? Je ziet dan geen overzicht meer tot je opnieuw koppelt met een code.")) return;
        // ook het meldingen-abonnement opzeggen, anders blijven namen en reacties hier binnenkomen
        const off = await sub.unsubscribe().catch(() => false);
        if (!off) { $("#err").textContent = "Meldingen uitzetten lukte niet. Probeer het nog eens."; return; }
        token = null; store.del("fa_owner"); $("#dash").innerHTML = ""; render();
      });
      return;
    }
    box.innerHTML = `<h2>Meldingen aanzetten</h2>
      <p class="muted">Krijg een melding als iemand een foto ${listNl(ACTS.map((a) => a[1]), "of")}.</p>
      <p><button class="btn dark" id="enable" type="button">Meldingen aanzetten</button></p><p class="err" id="err" role="status" aria-live="polite"></p>`;
    $("#enable").addEventListener("click", (e) => busy(e.currentTarget, async () => {
      try {
        const perm = await Notification.requestPermission();
        if (perm !== "granted") throw new Error("Meldingen zijn niet toegestaan. Zet ze aan bij Instellingen › Meldingen › " + SITE.title + ".");
        const reg = await navigator.serviceWorker.register("../sw.js", { scope: "../" });
        await navigator.serviceWorker.ready;
        const s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: ub64(SITE.vapid) });
        await api("/owner/subscribe", { method: "POST", body: { subscription: s.toJSON() } });
        await api("/owner/test", { method: "POST" });
        render();
      } catch (err) { $("#err").textContent = err.message; }
    }));
  }

  // ---- overzicht: tijdlijn per dag → per persoon, of per foto
  const TZ = "Europe/Amsterdam";
  const dayFmt = new Intl.DateTimeFormat("nl-NL", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
  const timeFmt = new Intl.DateTimeFormat("nl-NL", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
  const dayKey = (ts) => dayFmt.format(ts);
  function dayLabel(ts) {
    const k = dayKey(ts);
    if (k === dayKey(Date.now())) return "Vandaag";
    if (k === dayKey(Date.now() - 86400000)) return "Gisteren";
    const o = { timeZone: TZ, weekday: "long", day: "numeric", month: "long" };
    if (new Date(ts).getFullYear() !== new Date().getFullYear()) o.year = "numeric";
    const s = new Date(ts).toLocaleDateString("nl-NL", o);
    return s[0].toUpperCase() + s.slice(1);
  }
  const HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-9.3-9.4C1.4 7.6 3.7 4 7.3 4c2 0 3.6 1.1 4.7 2.7C13.1 5.1 14.7 4 16.7 4c3.6 0 5.9 3.6 4.6 7.1-1.8 4.8-9.3 9.4-9.3 9.4z"/></svg>';
  const DOWN = '<svg class="dl" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 11l5 5 5-5M5 20h14"/></svg>';
  const plural = (n, one, more) => `${n} ${n === 1 ? one : more}`;
  const count = (likes, dls) => [likes || !dls ? plural(likes, "like", "likes") : "", dls ? plural(dls, "download", "downloads") : ""].filter(Boolean).join(", ");
  const ANON = "Iemand zonder naam";
  const isNew = (ts) => prevSeen && ts > prevSeen;
  const TABS = { tijd: "Tijdlijn", persoon: "Per persoon", foto: "Per foto" };
  let tab = TABS[store.get("fa_beheer_tab")] ? store.get("fa_beheer_tab") : "tijd";
  let meta = null;
  async function siteMeta() {
    if (meta) return meta;
    const get = (u) => fetch(u, { cache: "no-cache" }).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
    const [titles, names] = await Promise.all([get("../albums.json"), get("../fotonamen.json")]);
    return (meta = { titles, names });
  }
  const nr = (m, album, id) => (/^\d+$/.test(id) ? id : (m.names[`${album}/${id}`] || id).replace(/^Foto /, ""));
  const byId = (a, b) => a - b || a.localeCompare(b, "nl", { numeric: true }); // nummers op waarde, andere id's op naam
  function thumb(photo, m, cls = "") {
    const [a, id] = photo.split("/");
    const label = m.names[photo] || `Foto ${id}`;
    if (id === "gastenboek") return `<a class="tl-thumb guest" href="../album/${esc(a)}/#gastenboek" title="Gastenboek" aria-label="Gastenboek"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H11l-4 4v-4H4z"/></svg></a>`;
    return `<a class="tl-thumb${cls}" href="../album/${esc(a)}/#${esc(id)}" title="${esc(label)}"><img src="../img/${esc(a)}/${esc(id)}-sm.jpg" alt="${esc(label)}" loading="lazy"></a>`;
  }

  // blok fotootjes: 14 + de knop vult op een telefoon precies drie rijen
  const MAX = 14;
  const thumbs = (xs, m) => `<div class="tl-thumbs">${xs.map((x, i) => thumb(x.photo, m, i >= MAX ? " hide" : "")).join("")}${xs.length > MAX ? `<button class="tl-more" type="button" aria-label="Toon nog ${xs.length - MAX}">+${xs.length - MAX}</button>` : ""}</div>`;

  function timelineHtml(d, m) {
    const days = new Map();
    const add = (ts, pk, who, push) => {
      const k = dayKey(ts);
      if (!days.has(k)) days.set(k, { ts, people: new Map() });
      const day = days.get(k);
      day.ts = Math.max(day.ts, ts);
      if (!day.people.has(pk)) day.people.set(pk, { who: "", likes: [], comments: [], downloads: [], first: ts, last: ts });
      const p = day.people.get(pk);
      p.first = Math.min(p.first, ts); p.last = Math.max(p.last, ts);
      if (!p.who && who) p.who = who;
      push(p);
    };
    d.likes.forEach((l) => add(l.created, l.pk, l.wie, (p) => p.likes.push(l)));
    d.comments.forEach((c) => add(c.created, c.name.trim() ? `n:${c.name.trim().toLowerCase()}` : `r:${c.id}`, c.name, (p) => p.comments.push(c)));
    (d.downloads || []).forEach((x) => add(x.created, x.pk, x.wie, (p) => p.downloads.push(x)));
    if (!days.size) return `<p class="muted tl-empty">Nog geen ${listNl(ACTS.map((a) => a[0] + "s"), "of")}.</p>`;
    return [...days.values()].sort((a, b) => b.ts - a.ts).map((day) => {
      const cards = [...day.people.values()].sort((a, b) => b.last - a.last).map((p) => {
        const likes = p.likes.sort((a, b) => a.created - b.created);
        const dls = p.downloads.sort((a, b) => a.created - b.created);
        const albums = [...new Set([...likes, ...p.comments, ...dls].map((x) => m.titles[x.album] || x.album))];
        const dl = dls.length ? `${plural(dls.length, "foto", "foto's")} gedownload` : "";
        const sum = [likes.length ? `${plural(likes.length, "foto", "foto's")} leuk` : dl, p.comments.length ? plural(p.comments.length, "reactie", "reacties") : "",
          albums.join(", ")].filter(Boolean).join(", ");
        const t1 = timeFmt.format(p.first), t2 = timeFmt.format(p.last);
        const nieuw = [...likes, ...p.comments, ...dls].some((x) => isNew(x.created));
        const coms = p.comments.length ? `<ul class="tl-comments">${p.comments.sort((a, b) => a.created - b.created).map((c) => `<li>${thumb(c.photo, m)}<div><p>${esc(c.text)}</p><small>${timeFmt.format(c.created)}, ${esc(m.names[c.photo] || `Foto ${c.photo.split("/")[1]}`)}</small><button type="button" class="del" data-hide="${c.id}">Verberg</button></div></li>`).join("")}</ul>` : "";
        return `<section class="owner-card tl-card">
          <div class="tl-head"><div>${nieuw ? '<span class="new">Nieuw</span>' : ""}<b>${esc(p.who || ANON)}</b></div><span>${t1 === t2 ? t1 : `${t1} – ${t2}`}</span></div>
          <p class="tl-sum">${esc(sum)}</p>${likes.length ? thumbs(likes, m) : ""}${likes.length && dl ? `<p class="tl-sum tl-dl">${dl}</p>` : ""}${dl ? thumbs(dls, m) : ""}${coms}</section>`;
      }).join("");
      return `<h2>${esc(dayLabel(day.ts))}</h2>${cards}`;
    }).join("");
  }

  function perPhotoHtml(d, m) {
    const per = {};
    const row = (x) => (per[x.photo] = per[x.photo] || { photo: x.photo, album: x.album, names: [], dls: [], last: 0 });
    d.likes.forEach((l) => { const r = row(l); r.names.push(l.wie || ANON); r.last = Math.max(r.last, l.created); });
    (d.downloads || []).forEach((x) => { const r = row(x); r.dls.push(x.wie || ANON); r.last = Math.max(r.last, x.created); });
    const rows = Object.values(per).sort((a, b) => b.names.length - a.names.length || b.dls.length - a.dls.length || byId(a.photo.split("/")[1], b.photo.split("/")[1]));
    if (!rows.length) return `<p class="muted tl-empty">Nog geen likes${SITE.downloads ? " of downloads" : ""}.</p>`;
    if (!SITE.overzicht) return `<h2>Hoe meer likes, hoe groter</h2>${wall(rows, m)}`;
    // site met losse albums: elk album zijn eigen muur, nieuwste eerst (slug begint met de datum)
    return `<p class="tl-total">Hoe meer likes, hoe groter</p>` + [...new Set(rows.map((p) => p.album))].sort().reverse().map((a) => {
      const own = rows.filter((p) => p.album === a), total = (k) => own.reduce((n, p) => n + p[k].length, 0);
      return `<h3 class="wall-kop"><a href="../album/${esc(a)}/">${esc(m.titles[a] || a)}</a><small>${count(total("names"), total("dls"))}</small></h3>${wall(own, m)}`;
    }).join("");
  }
  function wall(rows, m) {
    const max = rows[0].names.length;
    // breedte in zesden: de meest gelikete foto's vullen de halve muur
    // hooguit 2 likes: één grote met twee kleinere ernaast, anders vallen er gaten
    const top = rows.filter((p) => p.names.length === max).length;
    const size = (n) => (max < 3 ? (max > 1 && n === max && top * 3 <= rows.length ? 4 : 2) : n > max * .75 ? 3 : n > max * .4 ? 2 : 1);
    return `<div class="wall">${rows.map((p) => {
      const id = p.photo.split("/")[1], label = m.names[p.photo] || `Foto ${id}`, dls = [...new Set(p.dls)], k = size(p.names.length); // op de kleinste fotootjes past maar één getal
      return `<button type="button" style="--k:${k}" aria-expanded="false" aria-label="${esc(label)}, ${plural(p.names.length, "like", "likes")}${dls.length ? `, ${plural(dls.length, "download", "downloads")}` : ""}"><img src="../img/${esc(p.album)}/${esc(id)}-sm.jpg" alt="" loading="lazy">${p.names.length || dls.length ? `<span>${p.names.length ? HEART + p.names.length : ""}${dls.length && (k > 1 || !p.names.length) ? DOWN + dls.length : ""}</span>` : ""}</button>
        <div class="wall-info" hidden><p>${isNew(p.last) ? '<span class="new">Nieuw</span>' : ""}<b>${esc(label)}</b>, ${esc(m.titles[p.album] || p.album)}</p>
          ${p.names.length ? `<p>Leuk gevonden door ${esc(listNl(p.names, "en"))}</p>` : ""}${dls.length ? `<p class="muted">Gedownload door ${esc(listNl(dls, "en"))}</p>` : ""}
          <a href="../album/${esc(p.album)}/#${esc(id)}">Bekijk de foto</a></div>`;
    }).join("")}</div>`;
  }

  // per persoon (zoals het eerdere overzicht): per album wie welke foto's leuk vond
  function perPersonHtml(d, m) {
    const albums = {};
    d.likes.forEach((l) => {
      const a = (albums[l.album] = albums[l.album] || {});
      const p = (a[l.pk] = a[l.pk] || { pk: l.pk, who: "", ids: [], dls: [], last: 0 });
      if (!p.who && l.wie) p.who = l.wie;
      p.ids.push(l.photo.split("/")[1]);
      p.last = Math.max(p.last, l.created);
    });
    (d.downloads || []).forEach((x) => {
      const a = (albums[x.album] = albums[x.album] || {});
      const p = (a[x.pk] = a[x.pk] || { pk: x.pk, who: "", ids: [], dls: [], last: 0 });
      if (!p.who && x.wie) p.who = x.wie;
      p.dls.push(x.photo.split("/")[1]); p.last = Math.max(p.last, x.created);
    });
    const html = Object.entries(albums).map(([album, people]) => {
      const rows = Object.values(people).sort((a, b) => b.last - a.last);
      const total = (k) => rows.reduce((n, p) => n + p[k].length, 0);
      const fotos = (ids) => `<div class="fotos">${ids.sort(byId).map((id) => `<a href="../album/${esc(album)}/#${esc(id)}" title="${esc(m.names[`${album}/${id}`] || "")}"><img src="../img/${esc(album)}/${esc(id)}-sm.jpg" alt="${esc(m.names[`${album}/${id}`] || `Foto ${id}`)}" loading="lazy"><b>${esc(nr(m, album, id))}</b></a>`).join("")}</div>`;
      return `<section class="owner-card"><h3><a href="../album/${esc(album)}/">${esc(m.titles[album] || album)}</a><small>${count(total("ids"), total("dls"))}</small></h3>
        <ul class="people">${rows.map((p) => `<li><div class="who">${isNew(p.last) ? '<span class="new">Nieuw</span>' : ""}<b>${esc(p.who || ANON)}</b>${p.who ? "" : `<span class="muted">, toestel ${esc(p.pk.slice(2, 8))}</span>`}<span class="muted">, ${count(p.ids.length, p.dls.length)}, ${ago(p.last)}</span></div>
          ${p.ids.length ? fotos(p.ids) : ""}${p.ids.length && p.dls.length ? '<p class="tl-sum tl-dl">Gedownload</p>' : ""}${p.dls.length ? fotos(p.dls) : ""}</li>`).join("")}</ul></section>`;
    }).join("");
    return html || `<p class="muted tl-empty">Nog geen likes.</p>`;
  }
  function ago(ts) {
    const min = Math.round((Date.now() - ts) / 60000);
    if (min < 1) return "zojuist";
    if (min < 60) return `${min} min geleden`;
    const h = Math.round(min / 60); if (h < 24) return `${h} uur geleden`;
    return new Date(ts).toLocaleDateString("nl-NL", { day: "numeric", month: "long" });
  }
  const bodyHtml = (d, m) => (tab === "foto" ? perPhotoHtml(d, m) : tab === "persoon" ? perPersonHtml(d, m) : timelineHtml(d, m));

  // likes en reacties per dag, laatste twee weken: in één blik hoe een nieuw album aankomt
  function strip(d) {
    const day = (ts) => { const x = new Date(ts); x.setHours(0, 0, 0, 0); return x.getTime(); };
    const today = day(Date.now()), n = Array(14).fill(0), dates = n.map((_, i) => { const x = new Date(today); x.setDate(x.getDate() - 13 + i); return x; });
    const idx = new Map(dates.map((x, i) => [x.getTime(), i]));
    [...d.likes, ...(SITE.reacties !== false ? d.comments : []), ...(d.downloads || [])].forEach((x) => { const i = idx.get(day(x.created)); if (i !== undefined) n[i]++; });
    const max = Math.max(...n);
    if (!max) return "";
    const wd = new Intl.DateTimeFormat("nl-NL", { weekday: "short" }), dm = new Intl.DateTimeFormat("nl-NL", { weekday: "long", day: "numeric", month: "long" });
    const label = n.map((v, i) => v && `${dm.format(dates[i])}: ${v}`).filter(Boolean).join(", ");
    return `<div class="tl-strip" role="img" aria-label="${listNl(["Likes", SITE.reacties !== false && "reacties", d.downloads && "downloads"].filter(Boolean), "en")} per dag, laatste twee weken. ${esc(label)}">` +
      n.map((v, i) => `<span${i === 13 ? ' class="vandaag"' : ""}><b>${v || ""}</b><i style="--v:${v / max}"></i><small>${i === 13 ? "nu" : wd.format(dates[i]).slice(0, 2)}</small></span>`).join("") + "</div>";
  }

  // links versturen zonder deelknop op de site zelf (delen: false): alleen hier, voor de beheerder
  function shareHtml(m) {
    if (SITE.delen !== false) return "";
    const row = (path, name) => `<li><span>${esc(name)}</span><button class="btn" type="button" data-deel="${esc(path)}" data-naam="${esc(name)}" aria-label="Deel ${esc(name)}">Deel</button></li>`;
    return `<details class="owner-card deel"><summary>Deel met familie</summary><ul>${row("", "Alle albums")}${Object.keys(m.titles).sort().reverse().map((a) => row(`album/${a}/`, m.titles[a])).join("")}</ul></details>`;
  }
  async function share(btn) {
    const url = new URL("../" + btn.dataset.deel, location.href).href;
    if (navigator.share) { try { await navigator.share({ title: btn.dataset.deel ? btn.dataset.naam : SITE.title, url }); } catch (e) { /* geannuleerd */ } return; }
    try { await navigator.clipboard.writeText(url); btn.textContent = "Gekopieerd"; setTimeout(() => { btn.textContent = "Deel"; }, 2000); } catch (e) { prompt("Kopieer de link:", url); }
  }

  let shown = "";
  async function renderDash() {
    const box = $("#dash");
    if (!token) { box.hidden = true; return; }
    box.hidden = false;
    if (!box.innerHTML) box.innerHTML = `<p class="muted">Laden…</p>`;
    try {
      const [d, m] = await Promise.all([api("/owner/timeline"), siteMeta()]);
      // niets nieuws bij terugkomen in de app: laat staan wat opengeklapt is
      const sig = dayKey(Date.now()) + JSON.stringify(d);
      if (sig === shown && $("#tl-body")) return;
      shown = sig;
      // twee keer dezelfde foto bewaren telt één keer, net als bij likes; de laatste keer blijft staan
      if (d.downloads) d.downloads = [...new Map([...d.downloads].reverse().map((x) => [`${x.pk} ${x.photo}`, x])).values()];
      const people = new Set([...d.likes, ...(d.downloads || [])].map((l) => l.pk)).size;
      box.innerHTML = `${shareHtml(m)}<div class="segmented tl-tabs" role="group" aria-label="Weergave">
          ${Object.entries(TABS).map(([k, v]) => `<button class="chip" type="button" data-tab="${k}" aria-pressed="${tab === k}">${v}</button>`).join("")}</div>
        <p class="tl-total">${plural(d.likes.length, "like", "likes")}${d.downloads ? ` en ${plural(d.downloads.length, "download", "downloads")}` : ""} van ${plural(people, "persoon", "personen")}${SITE.reacties !== false ? `, ${plural(d.comments.length, "reactie", "reacties")}` : ""}</p>
        ${strip(d)}
        <div id="tl-body">${bodyHtml(d, m)}</div>`;
      box.querySelectorAll(".tl-tabs .chip").forEach((b) => b.addEventListener("click", () => {
        tab = b.dataset.tab; store.set("fa_beheer_tab", tab);
        box.querySelectorAll(".tl-tabs .chip").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
        $("#tl-body").innerHTML = bodyHtml(d, m);
      }));
      box.onclick = async (e) => {
        const deel = e.target.closest("[data-deel]");
        if (deel) return share(deel);
        const more = e.target.closest(".tl-more");
        if (more) more.parentElement.classList.add("open");
        const pick = e.target.closest(".wall button");
        if (pick) {
          const open = pick.getAttribute("aria-expanded") === "true";
          box.querySelectorAll('.wall [aria-expanded="true"]').forEach((x) => { x.setAttribute("aria-expanded", "false"); x.nextElementSibling.hidden = true; });
          if (!open) { pick.setAttribute("aria-expanded", "true"); pick.nextElementSibling.hidden = false; pick.nextElementSibling.scrollIntoView({ block: "nearest" }); }
        }
        const hide = e.target.closest("[data-hide]");
        if (hide && confirm("Deze reactie verbergen? Niemand ziet hem dan nog op de site.")) {
          try { await api(`/owner/comments/${hide.dataset.hide}`, { method: "DELETE" }); renderDash(); } catch (err) { alert(err.message); }
        }
      };
      store.set("fa_seen", String(Date.now()));
    } catch (err) { box.innerHTML = `<p class="err">${esc(err.message)}</p>`; if (!token) render(); }
  }

  function render() { renderSetup(); renderDash(); }
  render();
  document.addEventListener("visibilitychange", () => { if (!document.hidden && token) renderDash(); });
})();
