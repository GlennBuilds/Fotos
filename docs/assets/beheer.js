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

  // Nieuwere versie van de site online? Dan meteen verversen. (GitHub bewaart pagina's anders tot 10 minuten.)
  function checkVersion(script) {
    try {
      const u = new URL(location.href);
      if (u.searchParams.has("v")) { u.searchParams.delete("v"); history.replaceState(history.state, "", u.pathname + u.search + u.hash); }
    } catch (e) { /* */ }
    const me = SITE.v || "", s = document.querySelector(`script[src*="assets/${script}"]`);
    if (!me || !s || ["localhost", "127.0.0.1"].includes(location.hostname)) return;
    const url = new URL("../versie.json", s.src).href;
    let busy = false;
    const run = () => {
      if (busy || document.hidden) return;
      busy = true;
      fetch(`${url}?t=${Date.now()}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          busy = false;
          if (!d || !d.v || d.v <= me) return;
          if (document.documentElement.classList.contains("lb-open") || [...document.querySelectorAll("textarea, input")].some((x) => x.value && x.type !== "hidden" && x.name !== "website" && x.name !== "name")) { setTimeout(run, 30000); return; } // niet midden in iets; straks nog eens kijken
          // Hooguit drie pogingen per versie, met steeds een minuut meer ertussen. Elke poging krijgt een eigen adres:
          // kwam er toch nog een oude pagina terug (GitHub is niet overal tegelijk bijgewerkt), dan blijft die niet hangen.
          // De pogingen tellen per pagina: is de homepage al ververst, dan moet een album dat nog oud in de cache zit zelf ook meteen verversen.
          try {
            let t = JSON.parse(sessionStorage.getItem("fa_vt") || "{}");
            if (t.v !== d.v || !t.p) t = { v: d.v, p: {} };
            const mine = t.p[location.pathname] || { n: 0, t: 0 };
            const wait = mine.t + mine.n * 60000 - Date.now();
            if (mine.n >= 3) return;
            if (wait > 0) { setTimeout(run, wait + 1000); return; }
            t.p[location.pathname] = { n: mine.n + 1, t: Date.now() };
            sessionStorage.setItem("fa_vt", JSON.stringify(t));
          } catch (e) { return; } // zonder opslag niet herladen: dat kan blijven rondgaan
          const next = new URL(location.href);
          next.searchParams.set("v", `${d.v}.${Date.now().toString(36)}`);
          location.replace(next.href);
        })
        .catch(() => { busy = false; });
    };
    run();
    document.addEventListener("visibilitychange", run);
  }
  checkVersion("beheer.js");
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
    if (r.status === 401) { expired = !!token; token = null; store.del("fa_owner"); }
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
      // alles staat goed: één rustige regel onderaan, het overzicht staat bovenaan
      box.classList.add("quiet");
      box.innerHTML = `<details><summary><i class="ok" aria-hidden="true"></i>Meldingen staan aan</summary>
        <p class="muted">Je krijgt meteen een melding bij elke ${listNl(ACTS.map((a) => a[0]), "en")}.</p>
        <p class="quiet-actions"><button class="btn dark" id="test" type="button">Stuur testmelding</button><button class="btn quiet" id="unpair" type="button">Ontkoppel dit toestel</button></p>
        <p class="err" id="err" role="status" aria-live="polite"></p></details>`;
      $("#test").addEventListener("click", (e) => busy(e.currentTarget, async () => {
        try { const d = await api("/owner/test", { method: "POST" }); $("#err").textContent = d.sent ? "Testmelding verstuurd." : "Niet aangekomen: " + (d.errors || []).join("; "); }
        catch (err) { $("#err").textContent = err.message; }
      }));
      $("#unpair").addEventListener("click", () => {
        if (!confirm("Dit toestel ontkoppelen? Je ziet dan geen overzicht meer tot je opnieuw koppelt met een code.")) return;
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
  const plural = (n, one, more) => `${n} ${n === 1 ? one : more}`;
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
  const byId = (a, b) => a - b || a.localeCompare(b); // nummers op waarde, andere id's op naam
  function thumb(photo, m, cls = "") {
    const [a, id] = photo.split("/");
    const label = m.names[photo] || `Foto ${id}`;
    return `<a class="tl-thumb${cls}" href="../album/${esc(a)}/#${esc(id)}" title="${esc(label)}"><img src="../img/${esc(a)}/${esc(id)}-sm.jpg" alt="${esc(label)}" loading="lazy"></a>`;
  }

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
    const MAX = 15;
    return [...days.values()].sort((a, b) => b.ts - a.ts).map((day) => {
      const cards = [...day.people.values()].sort((a, b) => b.last - a.last).map((p) => {
        const likes = p.likes.sort((a, b) => a.created - b.created);
        const dls = p.downloads.sort((a, b) => a.created - b.created);
        const albums = [...new Set([...likes, ...p.comments, ...dls].map((x) => m.titles[x.album] || x.album))];
        const sum = [likes.length ? `${plural(likes.length, "foto", "foto's")} leuk` : "", p.comments.length ? plural(p.comments.length, "reactie", "reacties") : "",
          dls.length ? `${plural(dls.length, "download", "downloads")}` : "", albums.join(", ")].filter(Boolean).join(" · ");
        const t1 = timeFmt.format(p.first), t2 = timeFmt.format(p.last);
        const nieuw = [...likes, ...p.comments, ...dls].some((x) => isNew(x.created));
        const thumbs = likes.length ? `<div class="tl-thumbs">${likes.map((l, i) => thumb(l.photo, m, i >= MAX ? " hide" : "")).join("")}${likes.length > MAX ? `<button class="tl-more" type="button">+${likes.length - MAX}</button>` : ""}</div>` : "";
        const coms = p.comments.length ? `<ul class="tl-comments">${p.comments.sort((a, b) => a.created - b.created).map((c) => `<li>${thumb(c.photo, m)}<div><p>${esc(c.text)}</p><small>${timeFmt.format(c.created)} · ${esc(m.names[c.photo] || `foto ${c.photo.split("/")[1]}`)}</small><button type="button" class="del" data-hide="${c.id}">Verberg</button></div></li>`).join("")}</ul>` : "";
        const dlList = dls.length ? `<ul class="tl-comments">${dls.map((x) => `<li>${thumb(x.photo, m)}<div><p>Gedownload</p><small>${timeFmt.format(x.created)} · ${esc(m.names[x.photo] || `foto ${x.photo.split("/")[1]}`)}</small></div></li>`).join("")}</ul>` : "";
        return `<section class="owner-card tl-card">
          <div class="tl-head"><div>${nieuw ? '<span class="new">Nieuw</span>' : ""}<b>${esc(p.who || ANON)}</b></div><span>${t1 === t2 ? t1 : `${t1} – ${t2}`}</span></div>
          <p class="tl-sum">${esc(sum)}</p>${thumbs}${coms}${dlList}</section>`;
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
    if (!rows.length) return `<p class="muted tl-empty">Nog geen likes.</p>`;
    return `<h2>Meeste likes eerst</h2><ul class="per-photo">${rows.map((p) => {
      const id = p.photo.split("/")[1];
      return `<li>${thumb(p.photo, m, " thumb")}<div><div>${isNew(p.last) ? '<span class="new">Nieuw</span>' : ""}<b>${plural(p.names.length, "like", "likes")}</b><span class="muted">${p.dls.length ? ` · ${plural(p.dls.length, "download", "downloads")}` : ""} · ${esc(m.names[p.photo] || `Foto ${id}`)}</span></div>
        <div class="names">${p.names.map(esc).join(", ")}${p.dls.length ? `${p.names.length ? "<br>" : ""}Gedownload door ${[...new Set(p.dls)].map(esc).join(", ")}` : ""}</div></div></li>`;
    }).join("")}</ul>`;
  }

  // per persoon (zoals het eerdere overzicht): per album wie welke foto's leuk vond
  function perPersonHtml(d, m) {
    const albums = {};
    d.likes.forEach((l) => {
      const a = (albums[l.album] = albums[l.album] || {});
      const p = (a[l.pk] = a[l.pk] || { pk: l.pk, who: "", ids: [], dls: 0, last: 0 });
      if (!p.who && l.wie) p.who = l.wie;
      p.ids.push(l.photo.split("/")[1]);
      p.last = Math.max(p.last, l.created);
    });
    (d.downloads || []).forEach((x) => {
      const a = (albums[x.album] = albums[x.album] || {});
      const p = (a[x.pk] = a[x.pk] || { pk: x.pk, who: "", ids: [], dls: 0, last: 0 });
      if (!p.who && x.wie) p.who = x.wie;
      p.dls++; p.last = Math.max(p.last, x.created);
    });
    const html = Object.entries(albums).map(([album, people]) => {
      const rows = Object.values(people).sort((a, b) => b.last - a.last);
      const total = rows.reduce((n, p) => n + p.ids.length, 0);
      return `<section class="owner-card"><h3><a href="../album/${esc(album)}/">${esc(m.titles[album] || album)}</a><small>${plural(total, "like", "likes")}</small></h3>
        <ul class="people">${rows.map((p) => `<li><div class="who">${isNew(p.last) ? '<span class="new">Nieuw</span>' : ""}<b>${esc(p.who || ANON)}</b>${p.who ? "" : `<span class="muted"> · toestel ${esc(p.pk.slice(2, 8))}</span>`}<span class="muted"> · ${plural(p.ids.length, "like", "likes")}${p.dls ? ` · ${plural(p.dls, "download", "downloads")}` : ""} · ${ago(p.last)}</span></div>
          <div class="fotos">${p.ids.sort(byId).map((id) => `<a href="../album/${esc(album)}/#${esc(id)}" title="${esc(m.names[`${album}/${id}`] || "")}"><img src="../img/${esc(album)}/${esc(id)}-sm.jpg" alt="${esc(m.names[`${album}/${id}`] || `Foto ${id}`)}" loading="lazy"><b>${esc(nr(m, album, id))}</b></a>`).join("")}</div></li>`).join("")}</ul></section>`;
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

  async function renderDash() {
    const box = $("#dash");
    if (!token) { box.hidden = true; return; }
    box.hidden = false;
    if (!box.innerHTML) box.innerHTML = `<p class="muted">Laden…</p>`;
    try {
      const [d, m] = await Promise.all([api("/owner/timeline"), siteMeta()]);
      const people = new Set(d.likes.map((l) => l.pk)).size;
      box.innerHTML = `<div class="segmented tl-tabs" role="group" aria-label="Weergave">
          ${Object.entries(TABS).map(([k, v]) => `<button class="chip" type="button" data-tab="${k}" aria-pressed="${tab === k}">${v}</button>`).join("")}</div>
        <p class="tl-total">${plural(d.likes.length, "like", "likes")} van ${plural(people, "persoon", "personen")}${SITE.reacties !== false ? ` · ${plural(d.comments.length, "reactie", "reacties")}` : ""}${d.downloads ? ` · ${plural(d.downloads.length, "download", "downloads")}` : ""}</p>
        <div id="tl-body">${bodyHtml(d, m)}</div>`;
      box.querySelectorAll(".tl-tabs .chip").forEach((b) => b.addEventListener("click", () => {
        tab = b.dataset.tab; store.set("fa_beheer_tab", tab);
        box.querySelectorAll(".tl-tabs .chip").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
        $("#tl-body").innerHTML = bodyHtml(d, m);
      }));
      box.onclick = async (e) => {
        const more = e.target.closest(".tl-more");
        if (more) more.parentElement.classList.add("open");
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
