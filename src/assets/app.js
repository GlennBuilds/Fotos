/* Fotoalbum — interactie */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const mem = {}; // opslag geblokkeerd (geen cookies): onthouden zolang de pagina open is
  const store = {
    get(k) { let v = null; try { v = localStorage.getItem(k); } catch (e) { /* geblokkeerd */ } return v ?? mem[k] ?? null; },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { mem[k] = v; } },
  };
  const SITE = JSON.parse($("#site-data").textContent);
  const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
  const API = (LOCAL ? "/api" : (SITE.api || "")).replace(/\/$/, "");
  const COMMENTS = SITE.reacties !== false, DOWNLOADS = !!SITE.downloads; // per site (familiesite: geen reacties, downloads gelogd)
  const OWNER = (SITE.owner || "de maker").split(" ")[0];

  addEventListener("keydown", (e) => { if (e.key === "Tab") document.documentElement.classList.add("kbd"); }, true);
  addEventListener("pointerdown", () => document.documentElement.classList.remove("kbd"), true);

  // foto's in het raster verschijnen zacht zodra ze binnen zijn; het vlak heeft tot dan de kleur van de foto.
  // Wat al geladen is, krijgt "ok" in dezelfde stap als "js": dan knippert er niets.
  document.documentElement.classList.add("js");
  document.querySelectorAll(".tile img").forEach((im) => {
    const ok = () => im.classList.add("ok"), mis = () => im.parentElement.classList.add("mis");
    if (im.complete) (im.naturalWidth ? ok() : mis());
    else { im.addEventListener("load", ok, { once: true }); im.addEventListener("error", mis, { once: true }); }
  });

  const clientId = (() => {
    let id = store.get("fa_client");
    if (!id) {
      id = (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));
      store.set("fa_client", id);
    }
    return id;
  })();

  async function api(path, opts = {}) {
    const init = { method: opts.method || "GET", headers: {} };
    if (opts.body) { init.body = JSON.stringify(opts.body); init.headers["Content-Type"] = "application/json"; }
    let r;
    try { r = await fetch(API + path, init); } catch (e) { throw new Error("Geen verbinding. Probeer het zo nog eens."); }
    let data = {};
    try { data = await r.json(); } catch (e) { /* leeg */ }
    if (!r.ok) throw new Error(data.error || "Er ging iets mis, probeer het later nog eens.");
    return data;
  }

  const I = {
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>',
    heart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-9.3-9.4C1.4 7.6 3.7 4 7.3 4c2 0 3.6 1.1 4.7 2.7C13.1 5.1 14.7 4 16.7 4c3.6 0 5.9 3.6 4.6 7.1-1.8 4.8-9.3 9.4-9.3 9.4z"/></svg>',
    talk: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5h16v10H9l-5 4v-14z"/></svg>',
    down: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/></svg>',
    share: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4M8 8l4-4 4 4M5 13v6h14v-6"/></svg>',
    info: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5v.5"/></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    prev: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
    next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>',
    more: '<svg class="dots" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01"/></svg>',
  };

  let toastT;
  function toast(msg) {
    let t = $(".toast");
    if (!t) { t = document.createElement("div"); t.className = "toast"; t.setAttribute("role", "status"); document.body.append(t); }
    t.textContent = msg;
    requestAnimationFrame(() => t.classList.add("show"));
    clearTimeout(toastT);
    toastT = setTimeout(() => t.classList.remove("show"), 4000);
  }
  const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // "16mm F1.4 DC DN | Contemporary 017" → "Sigma 16mm f/1.4"; "105.0 mm" → "105 mm"
  const niceLens = (s) => {
    const sigma = /\b(DC|DG)\b|\| (Contemporary|Art|Sports)/.test(s);
    const t = s.split(" | ")[0].replace(/\b(DC|DG|DN|HSM|OS)\b/g, "").replace(/\bF(\d)/, "f/$1").replace(/\.0 mm\b/, " mm").replace(/\s+/g, " ").trim();
    return sigma && !/sigma/i.test(t) ? `Sigma ${t}` : t;
  };
  const norm = (s) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

  function timeAgo(ts) {
    const s = Math.max(1, Math.round((Date.now() - ts) / 1000));
    if (s < 60) return "zojuist";
    const m = Math.round(s / 60); if (m < 60) return `${m} min geleden`;
    const h = Math.round(m / 60); if (h < 24) return `${h} uur geleden`;
    const d = Math.round(h / 24); if (d < 7) return d === 1 ? "gisteren" : `${d} dagen geleden`;
    return new Date(ts).toLocaleDateString("nl-NL", { day: "numeric", month: "long", year: "numeric" });
  }

  /* ------------------------------------------------------------ home */
  function initHome() {
    const chips = $$(".chip");
    const q = $("#search");
    const cards = $$(".card[data-cat]");
    const years = $$(".year");
    let cat = "";
    const sub = $(".home .subtitle"), subText = sub && sub.textContent;
    const plural = (k, one, more) => `${k}\u00a0${k === 1 ? one : more}`;
    cards.forEach((c) => { c.dataset.href = c.getAttribute("href"); try { c._sp = JSON.parse(c.dataset.sp || "[]"); } catch (e) { c._sp = []; } });
    function apply() {
      const term = norm((q && q.value || "").trim());
      let shown = 0;
      cards.forEach((c) => {
        const ok = (!cat || c.dataset.cat === cat) && (!term || c.dataset.search.includes(term));
        c.hidden = !ok; if (ok) shown++;
        // gevonden op een soortnaam: zeg welke foto's en open het album bij de eerste
        const hits = term.length > 1 ? c._sp.filter((x) => x[0].includes(term)) : [];
        const hit = $(".card-hit", c);
        if (hit) {
          hit.hidden = !hits.length;
          if (hits.length) {
            const names = [...new Set(hits.map((x) => x[2]))];
            hit.textContent = `${plural(hits.length, "foto", "foto's")}: ${names.length === 1 ? names[0] : plural(names.length, "soort", "soorten")}`;
          }
        }
        c.setAttribute("href", hits.length ? `${c.dataset.href}#${hits[0][1]}` : c.dataset.href);
      });
      years.forEach((y) => { y.hidden = !$(".card:not([hidden])", y); });
      if (sub) sub.textContent = term || cat ? `${plural(shown, "album", "albums")} gevonden` : subText;
      $("#empty").hidden = shown > 0;
      if (!shown) $("#empty p").textContent = term ? `Niets gevonden voor “${q.value.trim()}”. Staat het goed gespeld?` : "Geen albums gevonden.";
    }
    chips.forEach((ch) => ch.addEventListener("click", () => {
      cat = ch.dataset.cat;
      chips.forEach((x) => x.setAttribute("aria-pressed", String(x === ch)));
      apply();
    }));
    if (q) q.addEventListener("input", apply);
    // overgang naar een album: alleen de aangeklikte titel krijgt de naam, zodat die naar de albumkop vliegt
    $$(".card, .hero-link").forEach((link) => link.addEventListener("click", (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
      const t = $(".card-title, h1", link);
      if (t) t.style.viewTransitionName = "album-title";
    }));
    window.addEventListener("pageshow", () => $$(".card-title, .hero h1").forEach((t) => { t.style.viewTransitionName = ""; }));
    const clear = $("#clear");
    if (clear) clear.addEventListener("click", () => {
      q.value = ""; cat = "";
      chips.forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.cat === "")));
      apply(); q.focus();
    });
  }

  /* ------------------------------------------------------------ album */
  function initAlbum() {
    const A = JSON.parse($("#page-data").textContent);
    const photos = A.photos;
    const root = "../../";
    const key = (p) => `${A.slug}/${p.id}`;
    const soort = (p) => (p.film ? "Filmpje" : "Foto");
    const src = (p, size) => `${root}img/${A.slug}/${p.id}${p.film && size === "lg" ? ".mp4" : `-${size}.jpg`}`;
    const state = { likes: {}, comments: {}, mine: new Set(), on: !!API };
    const tiles = new Map($$(".tile").map((t) => [t.dataset.id, t]));

    /* foto niet geladen (slecht bereik): vanzelf opnieuw, ook zodra er weer verbinding is */
    tiles.forEach((t) => {
      const im = $("img", t);
      if (im.complete && im.naturalWidth) return;
      let tries = 0;
      const again = () => { if (im.complete && !im.naturalWidth) im.src = im.src; };
      const failed = () => { if (tries < 4) setTimeout(again, 1500 * 2 ** tries++); };
      im.addEventListener("load", () => { t.classList.remove("mis"); window.removeEventListener("online", again); }, { once: true });
      im.addEventListener("error", failed);
      window.addEventListener("online", again);
      if (im.complete) failed(); // al mislukt voordat dit script draaide
    });

    /* albumtitel in de menubalk zodra de grote titel uit beeld is */
    const bigTitle = $(".album-head h1"), topbar = $(".topbar");
    if (bigTitle && topbar && "IntersectionObserver" in window) {
      new IntersectionObserver(([e]) => topbar.classList.toggle("scrolled", !e.isIntersecting), { rootMargin: "-56px 0px 0px 0px" }).observe(bigTitle);
    }

    /* lightbox opbouwen */
    const lb = document.createElement("div");
    lb.className = "lb"; lb.hidden = true;
    lb.tabIndex = -1;
    lb.setAttribute("role", "dialog"); lb.setAttribute("aria-modal", "true"); lb.setAttribute("aria-label", "Fotoweergave");
    lb.innerHTML = `
      <div class="lb-stage">
        <div class="lb-top"><button class="lb-btn lb-close" aria-label="Sluiten">${I.close}</button><div class="lb-title"></div><span class="lb-count"></span></div>
        <button class="lb-btn lb-nav lb-prev" aria-label="Vorige foto">${I.prev}</button>
        <button class="lb-btn lb-nav lb-next" aria-label="Volgende foto">${I.next}</button>
        <figure class="lb-fig"><div class="lb-track"></div></figure>
        <div class="lb-bar">
          <button class="lb-act like" aria-pressed="false" aria-label="Vind ik leuk">${I.heart}<span class="n">0</span><span class="lb-pop" aria-hidden="true">${I.heart}</span></button>
          <button class="lb-act talk" aria-expanded="false" aria-label="Reacties">${I.talk}<span class="n">0</span></button>
          <a class="lb-act dl" download aria-label="Foto opslaan">${I.down}<span class="lbl">Opslaan</span></a>
          <button class="lb-act share" aria-label="Deel deze foto">${I.share}<span class="lbl">Delen</span></button>
          <button class="lb-act info" aria-expanded="false" aria-label="Over deze foto">${I.info}</button>
          <button class="lb-act more" aria-expanded="false" aria-haspopup="true" aria-label="Meer">${I.more}</button>
        </div>
        <div class="lb-menu" hidden>
          <button type="button" data-do="share">${I.share}Stuur door</button>
          <button type="button" data-do="info">${I.info}Over deze foto</button>
        </div>
      </div>
      <aside class="lb-panel" aria-label="Reacties en info">
        <div class="lb-panel-head"><h2>Reacties</h2><button class="lb-btn lb-pclose" aria-label="Paneel sluiten">${I.close}</button></div>
        <div class="lb-panel-body">
          <div class="lb-species" hidden></div>
          <div class="lb-exif"></div>
          <div class="lb-likers" hidden></div>
          <p class="lb-me" hidden></p>
          <ol class="lb-comments"></ol>
          <p class="lb-note"></p>
        </div>
        <form class="lb-form" autocomplete="on">
          <input class="hp" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">
          <textarea name="text" rows="2" maxlength="1000" placeholder="Schrijf een reactie…" aria-label="Reactie" required></textarea>
          <div class="row"><input name="name" maxlength="40" placeholder="Je naam" aria-label="Je naam" autocomplete="given-name" required><button type="submit">Plaatsen</button></div>
        </form>
      </aside>
      <div class="lb-ask" hidden>
        <form class="lb-ask-card" role="alertdialog" aria-modal="true" aria-labelledby="lb-ask-h" aria-describedby="lb-ask-p">
          <h2 id="lb-ask-h">Hoe heet je?</h2>
          <p id="lb-ask-p">${SITE.naamplicht ? "Vul eerst je naam in, dan kun je foto's leuk vinden en opslaan." : `Dan weet ${escHtml(OWNER)} van wie de like${DOWNLOADS ? " of download" : ""} komt.`} Alleen ${escHtml(OWNER)} ziet je naam.${COMMENTS ? " Bij een reactie zien anderen hem ook." : ""} Dit vragen we op dit toestel maar één keer.</p>
          <input name="n" maxlength="40" placeholder="Je naam" aria-label="Je naam" autocomplete="given-name">
          <div class="row"><button type="button" class="skip">${SITE.naamplicht ? "Annuleer" : "Niet nu"}</button><button type="submit" disabled>Klaar</button></div>
        </form>
      </div>`;
    document.body.append(lb);
    const el = {
      track: $(".lb-track", lb), count: $(".lb-count", lb), prev: $(".lb-prev", lb), next: $(".lb-next", lb),
      like: $(".like", lb), talk: $(".talk", lb), dl: $(".dl", lb), share: $(".share", lb), info: $(".info", lb),
      pop: $(".lb-pop", lb), exif: $(".lb-exif", lb), list: $(".lb-comments", lb), note: $(".lb-note", lb),
      form: $(".lb-form", lb), title: $(".lb-panel-head h2", lb), stage: $(".lb-stage", lb),
      more: $(".more", lb), menu: $(".lb-menu", lb),
    };
    const narrow = () => window.innerWidth <= 820;
    if (!state.on) el.like.hidden = true;
    if (!state.on || !COMMENTS) { el.talk.hidden = true; el.form.hidden = true; }
    if (SITE.delen === false) { el.share.hidden = true; lb.classList.add("no-share"); } // dan staat info gewoon in de balk
    el.form.elements.name.value = store.get("fa_name") || "";

    let cur = -1, pushed = false, panelPushed = false, closing = false, lastFocus = null, panelMode = null;
    const oneDay = new Set(photos.filter((p) => !p.van).map((p) => (p.taken || "").slice(0, 10))).size === 1;

    // Schuifbaan zoals Foto's: alle foto's naast elkaar, de telefoon doet het vegen zelf (meeveren, uitlopen, vastklikken).
    const GAP = 20;
    el.track.innerHTML = photos.map((p, i) =>
      `<div class="lb-slide${p.film ? " film" : ""}"><img class="lb-img" alt="${p.van ? `${soort(p)} van ${escHtml(p.van)}` : `${escHtml(A.title)} — ${soort(p).toLowerCase()} ${i + 1}`}" width="${p.w}" height="${p.h}" decoding="async" draggable="false">${p.film ? `<button class="lb-play" type="button" aria-label="Filmpje afspelen"><span class="speel">${I.play}</span></button>` : ""}</div>`).join("");
    const imgs = $$(".lb-img", el.track);
    const step = () => el.track.clientWidth + GAP;
    const indexAt = () => Math.max(0, Math.min(photos.length - 1, Math.round(el.track.scrollLeft / step())));
    function loadAround(c) {
      imgs.forEach((im, j) => {
        const d = Math.abs(j - c), p = photos[j];
        if (d <= 1) {
          if (!im.dataset.s) { im.src = src(p, "sm"); im.dataset.s = "sm"; }
          if (im.dataset.s === "sm" && !p.film) {
            const big = new Image();
            big.onload = () => { if (im.dataset.s === "lg-wait") { im.src = big.src; im.dataset.s = "lg"; } };
            big.onerror = () => {
              if (im.dataset.s === "lg-wait") im.dataset.s = "sm"; // bij terugbladeren opnieuw proberen
              if (j === cur) toast("Deze foto laadt niet. Heb je verbinding?");
            };
            big.src = src(p, "lg");
            im.dataset.s = "lg-wait";
          }
        } else if (d <= 3) {
          if (!im.dataset.s) { im.src = src(p, "sm"); im.dataset.s = "sm"; }
        } else if (im.dataset.s) {
          im.removeAttribute("src"); delete im.dataset.s; // geheugen sparen
        }
      });
    }

    function spName(sp) {
      if (sp.nl) return sp.nl.charAt(0).toUpperCase() + sp.nl.slice(1);
      return sp.sci.replace(/\s+spec\.$/, " (geslacht)");
    }

    function paintTile(p) {
      const t = tiles.get(p.id); if (!t) return;
      const l = state.likes[key(p)] || 0, c = state.comments[key(p)] || 0;
      const b = $(".badges", t);
      b.innerHTML = (l ? `<span class="h">${I.heart}${l}</span>` : "") + (c ? `<span>${I.talk}${c}</span>` : "");
      t.classList.toggle("has-badges", !!(l || c));
      let me = $(".me", t);
      if (!me) { me = document.createElement("span"); me.className = "me"; me.innerHTML = I.heart; t.append(me); }
      me.hidden = !state.mine.has(key(p));
    }
    function paintHead() {
      paintFavs();
      const s = $(".album-stats"); if (!s || !state.on) return;
      const l = Object.values(state.likes).reduce((a, b) => a + b, 0);
      const c = Object.values(state.comments).reduce((a, b) => a + b, 0);
      const on = document.documentElement.classList.contains("show-counts");
      if (state.mine.size) store.set("fa_liked", "1");
      s.innerHTML = (l ? `<span class="h">${I.heart}${l} ${l === 1 ? "like" : "likes"}</span>` : "") + (COMMENTS && c ? `<span>${I.talk}${c} ${c === 1 ? "reactie" : "reacties"}</span>` : "") +
        (state.mine.size ? `<span class="key-me"><i aria-hidden="true">${I.heart}</i>jouw like</span>` : "") +
        (SITE.tellers || !(l || c) ? "" : `<button class="switch" type="button" role="checkbox" aria-checked="${on}"><i></i>Aantallen bij foto's</button>`) +
        (state.mine.size ? "" : HINT);
    }
    // nog nooit een hartje gegeven op dit toestel: één rustige regel die zegt hoe het werkt (staat er meteen, zodat het raster niet verspringt)
    const HINT = `<span class="hint">Tik op een foto om hem groot te zien${state.on ? " en een hartje te geven" : ""}.</span>`;
    {
      const s = $(".album-stats");
      if (s && state.on) { s.hidden = false; if (!store.get("fa_liked")) s.innerHTML = HINT; }
    }
    function setCounts(on) {
      document.documentElement.classList.toggle("show-counts", on);
      store.set("fa_counts", on ? "1" : "0");
      const b = $(".album-stats .switch");
      if (b) b.setAttribute("aria-checked", String(on));
    }
    document.documentElement.classList.toggle("show-counts", !!SITE.tellers || store.get("fa_counts") === "1"); // tellers: aantallen altijd aan
    const statsEl = $(".album-stats");
    if (statsEl) statsEl.addEventListener("click", (e) => {
      if (e.target.closest(".switch")) setCounts(!document.documentElement.classList.contains("show-counts"));
    });
    // Alleen voor Glenn (gekoppeld toestel, zie /beheer/): wie heeft deze foto geliket
    const ownerToken = store.get("fa_owner");
    const who = {};
    async function loadWho() {
      if (!ownerToken || !state.on) return;
      try {
        const r = await fetch(API + "/owner/overview", { headers: { Authorization: `Bearer ${ownerToken}` } });
        if (!r.ok) return;
        const d = await r.json();
        Object.keys(who).forEach((k) => delete who[k]);
        d.likes.filter((x) => x.album === A.slug).forEach((x) => String(x.fotos || "").split(",").forEach((f) => {
          if (f) (who[`${A.slug}/${f}`] = who[`${A.slug}/${f}`] || []).push(x.wie);
        }));
        paintActions();
      } catch (e) { /* niet erg */ }
    }
    function paintWho() {
      const box = $(".lb-likers", lb), p = photos[cur];
      const names = (p && who[key(p)]) || [];
      box.hidden = !ownerToken || !state.on;
      if (!box.hidden) {
        box.innerHTML = `<b>${I.heart}Geliket door</b>` +
          (names.length ? `<span>${names.map(escHtml).join(", ")}</span>` : `<span class="none">Nog niemand</span>`);
      }
    }

    function paintMe() {
      const box = $(".lb-me", lb), name = store.get("fa_name");
      box.hidden = !state.on;
      box.innerHTML = name ? `Je naam: ${escHtml(name)} <button type="button">Wijzig</button>`
        : `Nog geen naam <button type="button">Naam invullen</button>`;
      el.form.elements.name.hidden = !!name; // naam wijzigen kan via de regel hierboven, niet per ongeluk in het formulier
      el.form.classList.toggle("named", !!name); // dan staat Plaatsen naast het tekstvak (blijft boven het toetsenbord)
    }
    // een teller die op dezelfde foto omhoog gaat, wipt even op: je ziet dat het gelukt is
    function count(b, v, k) {
      const n = $(".n", b), old = +n.textContent || 0;
      n.textContent = v || "";
      if (b._k === k && v > old) { n.classList.remove("bump"); void n.offsetWidth; n.classList.add("bump"); }
      b._k = k;
    }
    function paintActions() {
      const p = photos[cur]; if (!p) return;
      const k = key(p);
      paintWho(); paintMe();
      el.like.setAttribute("aria-pressed", String(state.mine.has(k)));
      count(el.like, state.likes[k], k);
      count(el.talk, state.comments[k], k);
      el.like.setAttribute("aria-label", `Vind ik leuk, ${state.likes[k] || 0}`);
      el.talk.setAttribute("aria-label", `Reacties, ${state.comments[k] || 0}`);
    }

    async function loadStats() {
      if (!state.on) return;
      try {
        const d = await api(`/stats?album=${encodeURIComponent(A.slug)}&client=${encodeURIComponent(clientId)}`);
        state.likes = d.likes || {}; state.comments = d.comments || {}; state.mine = new Set(d.mine || []);
        // naam bekend bij de server maar niet meer op dit toestel (bijv. opslag gewist): herstellen
        if (d.name && !store.get("fa_name")) { store.set("fa_name", d.name); el.form.elements.name.value = d.name; }
        photos.forEach(paintTile); paintHead(); paintActions();
      } catch (e) { /* likes tijdelijk niet beschikbaar */ }
    }

    function show(i, jump = false) {
      if (flyer && i !== cur) killFly();
      if (i !== cur) stopFilm();
      cur = Math.max(0, Math.min(photos.length - 1, i));
      if (Z.img && Z.img !== imgs[cur]) zReset(false);
      if (jump) el.track.scrollLeft = cur * step();
      const p = photos[cur];
      const groep = photos.filter((x) => x.van === p.van); // foto's van anderen tellen per persoon
      el.count.textContent = `${groep.indexOf(p) + 1} van ${groep.length}`;
      const vak = tiles.get(p.id) && tiles.get(p.id).closest("details");
      if (vak) vak.open = true; // doorgeveegd of via een link: dan staat de foto straks ook open in het album
      {
        const t = p.taken ? new Date(p.taken) : null;
        const dateTxt = t ? t.toLocaleDateString("nl-NL", { day: "numeric", month: "long", year: "numeric" }) : A.title;
        const timeTxt = t ? t.toLocaleTimeString("nl-NL", { hour: "2-digit", minute: "2-digit" }) : "";
        $(".lb-title", lb).innerHTML = p.van ? `<b>${soort(p)} van ${escHtml(p.van)}</b>` : p.sp
          ? `<b>${escHtml(spName(p.sp))}</b><small>${escHtml(dateTxt)}${timeTxt ? ", " + timeTxt : ""}</small>`
          : oneDay ? `<b>${escHtml(A.title)}</b>` : `<b>${escHtml(dateTxt)}</b><small>${escHtml(timeTxt)}</small>`;
      }
      const spBox = $(".lb-species", lb);
      spBox.hidden = !p.sp;
      if (p.sp) {
        const lvl = (p.sp.niveau || "").toLowerCase();
        const kind = { geslacht: "Geslacht", soortgroep: "Soortgroep", familie: "Familie", orde: "Orde", klasse: "Klasse", sectie: "Sectie", groep: "Groep" }[lvl] || "Soort";
        const how = p.sp.bron === "iNaturalist"
          ? (p.sp.zeker ? "naam bevestigd door kenners op iNaturalist" : "naam nog niet bevestigd door kenners")
          : `${p.sp.zeker ? "zeker" : "onzeker"} gedetermineerd op waarneming.nl`;
        const sci = p.sp.sci.replace(/\s+sl,?\s*incl\..*$/i, " s.l.");
        spBox.innerHTML = `<b>${escHtml(spName(p.sp))}</b>` +
          (p.sp.nl ? `<i>${escHtml(sci)}</i>` : "") +
          `<span>${kind}, ${how}` +
          (p.sp.via ? (photos.some((x) => x.id === p.sp.via) ? ` (via <a class="via" href="#${escHtml(p.sp.via)}">een andere foto van deze vondst</a>)` : " (via een andere foto van deze vondst)") : "") + `</span>` +
          (p.sp.url ? `<a href="${escHtml(p.sp.url)}" target="_blank" rel="noopener">Over deze soort op waarneming.nl</a>` : "");
      }
      el.prev.disabled = cur === 0; el.next.disabled = cur === photos.length - 1;
      const large = src(p, "lg");
      loadAround(cur);
      el.dl.href = large;
      el.dl.setAttribute("download", fileName(p));
      if (p.film) filmT = setTimeout(() => fileOf(p).catch(() => {}), 400); // blijf je erbij, dan alvast ophalen: scheelt wachten na de tik
      const ex = [];
      if (p.taken) {
        const d = new Date(p.taken);
        ex.push(`<b>${d.toLocaleDateString("nl-NL", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}, ${d.toLocaleTimeString("nl-NL", { hour: "2-digit", minute: "2-digit" })}</b>`);
      }
      if (SITE.camera !== false && p.camera) ex.push(`<span>${escHtml(p.camera)}${p.lens ? ", " + escHtml(niceLens(p.lens)) : ""}</span>`);
      if (SITE.camera !== false && p.settings) ex.push(`<span>${escHtml(p.settings.replace(/ · /g, ", "))}</span>`);
      el.exif.innerHTML = ex.join("");
      paintActions();
      const hash = `#${p.id}`;
      if (location.hash !== hash) { try { history.replaceState(history.state, "", hash); } catch (e) { /* te vaak achter elkaar */ } }
      if (panelMode === "talk") { clearTimeout(show.t); show.t = setTimeout(loadComments, 250); }
      syncPanel();
    }
    // filmpje: in één keer ophalen, want de iPhone wil stukjes van een bestand en die geeft Cloudflare niet
    // shortcut: het hele filmpje komt dan binnen; bij filmpjes van minuten is dat lang wachten
    let film = null, filmT;
    function stopFilm() {
      clearTimeout(filmT);
      if (!film) return;
      film.vak.classList.remove("busy"); URL.revokeObjectURL(film.src); film.remove(); film = null;
    }
    async function playFilm() {
      if (film) return;
      const p = photos[cur], v = film = document.createElement("video");
      v.vak = imgs[cur].parentElement; v.vak.classList.add("busy");
      v.controls = v.playsInline = true; v.setAttribute("controlslist", "nodownload");
      v.load(); // meteen na de tik, anders mag de iPhone na het ophalen niet zelf starten
      try {
        const f = await fileOf(p);
        if (film !== v) return; // intussen doorgeveegd
        v.src = URL.createObjectURL(f); v.vak.append(v); v.vak.classList.remove("busy");
        v.play().catch(() => {}); // mag het niet, dan staat de knop van de speler er
        v.focus({ preventScroll: true });
      } catch (e) { if (film === v) { stopFilm(); toast("Dit filmpje laadt niet. Heb je verbinding?"); } }
    }
    el.track.addEventListener("click", (e) => { if (e.target.closest(".lb-play")) playFilm(); });

    // telefoon: het vel is zo hoog als de inhoud (info) en de foto krijgt de rest
    function syncPanel() {
      requestAnimationFrame(() => { if (panelMode) lb.style.setProperty("--ph", `${panel.offsetHeight}px`); });
    }

    // de foto groeit uit zijn tegel en gaat bij sluiten terug; niet bij "verminder beweging"
    const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
    let flyer = null;
    const killFly = () => { if (flyer) { flyer._done(); flyer = null; } };
    // transform + bijsnijding waarmee een w×h-beeld precies op rechthoek r ligt, zoals een tegel (object-fit: cover)
    function onRect(r, w, h) {
      const s = Math.max(r.width / w, r.height / h);
      return [`translate(${r.left - (w * s - r.width) / 2}px, ${r.top - (h * s - r.height) / 2}px) scale(${s})`,
        `inset(${(h - r.height / s) / 2}px ${(w - r.width / s) / 2}px)`];
    }
    function fly(srcUrl, big, small, grow, done) {
      killFly();
      const f = flyer = new Image(); f.className = "flyer"; f.alt = ""; f.src = srcUrl;
      f.style.width = `${big.width}px`; f.style.height = `${big.height}px`;
      const full = [`translate(${big.left}px, ${big.top}px)`, "inset(0px 0px)"], tile = onRect(small, big.width, big.height);
      const [a, b] = grow ? [tile, full] : [full, tile];
      f.style.transition = "none"; f.style.transform = a[0]; f.style.clipPath = a[1];
      document.body.append(f); f.getBoundingClientRect();
      f.style.transition = ""; f.style.transform = b[0]; f.style.clipPath = b[1];
      let t;
      f._done = () => { clearTimeout(t); f.remove(); done(); };
      t = setTimeout(() => flyer === f && killFly(), 600); // transitionend komt niet altijd (tab verborgen)
      f.addEventListener("transitionend", (e) => { if (e.propertyName === "transform" && flyer === f) killFly(); });
    }
    // waar de foto in de weergave komt te staan: passend in de schuifbaan, in het midden
    function stageRect(ar) {
      const r = el.track.getBoundingClientRect();
      const w = Math.min(r.width, r.height * ar), h = w / ar;
      return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h) / 2, width: w, height: h };
    }

    function photoRect(im) { // het beeldvak is groter dan de foto erin (object-fit: contain)
      const B = im.getBoundingClientRect(), k = Math.min(B.width / im.getAttribute("width"), B.height / im.getAttribute("height"));
      const w = im.getAttribute("width") * k, h = im.getAttribute("height") * k;
      return { left: B.left + (B.width - w) / 2, top: B.top + (B.height - h) / 2, width: w, height: h };
    }
    // telefoon dwars: de foto vult het scherm, de knoppen gaan na een paar tellen weg en komen terug met een tik
    const land = matchMedia("(orientation: landscape) and (max-height: 500px)");
    let bareT;
    function wake() {
      clearTimeout(bareT); lb.classList.remove("bare");
      if (land.matches) bareT = setTimeout(() => { if (land.matches && !panelMode && el.menu.hidden && ask.hidden) lb.classList.add("bare"); }, 2500);
    }
    land.addEventListener("change", wake);
    lb.addEventListener("focusin", (e) => { if (e.target !== lb) wake(); });

    function open(i, instant = false, from = null) {
      lastFocus = document.activeElement;
      dismissReset(false);
      if (photos.some((p) => p.van)) history.scrollRestoration = "manual"; // na het sluiten staat de laatst bekeken foto in beeld, niet de plek waar je begon
      if (!pushed) { history.pushState({ lb: 1 }, "", `#${photos[i].id}`); pushed = true; }
      lb.hidden = false;
      document.documentElement.classList.add("lb-open");
      $$("body > :not(.lb)").forEach((x) => { x.inert = true; });
      if (instant) { lb.style.transition = "none"; lb.classList.add("show"); requestAnimationFrame(() => { lb.style.transition = ""; }); } // binnenkomst via een fotolink: meteen de foto
      else requestAnimationFrame(() => lb.classList.add("show"));
      const pref = store.get("fa_panel");
      if (pref && window.innerWidth > 820 && (pref === "info" || state.on)) setPanel(pref, false); else setPanel(null, false);
      lastW = el.track.clientWidth;
      show(i, true);
      wake();
      lb.focus({ preventScroll: true });
      const t = from || tiles.get(photos[i].id), im = t && $("img", t), real = imgs[i];
      if (!instant && !still() && im && im.complete && im.naturalWidth) {
        const box = t.getBoundingClientRect();
        if (box.bottom > 0 && box.top < innerHeight) {
          real.style.opacity = "0"; t.style.visibility = "hidden";
          fly(im.currentSrc || im.src, photos[i].film ? photoRect(real) : stageRect(im.naturalWidth / im.naturalHeight), box, true, () => {
            t.style.visibility = "";
            // de grote foto overnemen zodra die er is (anders even de kleine laten staan)
            const reveal = () => { real.style.opacity = ""; };
            if (real.complete && real.naturalWidth) reveal(); else { real.addEventListener("load", reveal, { once: true }); setTimeout(reveal, 3000); }
          });
        }
      }
    }
    function close(fromPop = false) {
      if (lb.hidden || !lb.classList.contains("show")) return;
      zReset(false); stopFilm();
      const t = tiles.get(photos[cur].id), real = imgs[cur];
      let flew = false;
      killFly();
      if (t) t.scrollIntoView({ block: "nearest", behavior: "instant" }); // meteen, anders weet de foto niet waar hij heen moet
      lb.classList.remove("show");
      document.documentElement.classList.remove("lb-open");
      $$("body > :not(.lb)").forEach((x) => { x.inert = false; });
      if (t && !still() && real.complete && real.naturalWidth && getComputedStyle(real).visibility !== "hidden") {
        const big = photoRect(real), box = t.getBoundingClientRect();
        if (big.width && box.bottom > 0 && box.top < innerHeight) {
          t.style.visibility = "hidden"; flew = true;
          fly(real.currentSrc || real.src, big, box, false, () => { t.style.visibility = ""; });
          real.style.opacity = "0"; setTimeout(() => { real.style.opacity = ""; }, 250);
        }
      }
      setTimeout(() => { if (lb.classList.contains("show")) return; lb.hidden = true; imgs.forEach((im) => { im.removeAttribute("src"); delete im.dataset.s; }); }, 200);
      el.menu.hidden = true;
      if (!fromPop && pushed) { closing = true; history.back(); } // popstate gaat door tot het album zelf
      else if (!fromPop) history.replaceState(null, "", location.pathname + location.search);
      pushed = panelPushed = false;
      (t || lastFocus).focus({ preventScroll: true });
      return flew;
    }

    function setPanel(mode, remember = true, fromPop = false) {
      if (!mode && panelMode && panelPushed && !fromPop) history.back(); // popstate zet daarna het adres van de foto in beeld goed
      panelMode = mode;
      el.menu.hidden = true; el.more.setAttribute("aria-expanded", "false");
      // telefoon: de terugknop sluit eerst het vel, dan pas de foto
      if (mode && narrow() && pushed && !panelPushed) { try { history.pushState({ lb: 1, panel: 1 }, "", location.hash); panelPushed = true; } catch (e) { /* */ } }
      lb.classList.toggle("panel-open", !!mode);
      lb.classList.toggle("mode-talk", mode === "talk");
      lb.classList.toggle("mode-info", mode === "info");
      el.talk.setAttribute("aria-expanded", String(mode === "talk"));
      el.info.setAttribute("aria-expanded", String(mode === "info"));
      const talk = mode === "talk";
      el.title.textContent = talk ? "Reacties" : "Over deze foto";
      el.list.hidden = !talk; el.note.hidden = !talk; el.form.hidden = !talk || !state.on;
      if (remember && window.innerWidth > 820) store.set("fa_panel", mode || "");
      if (talk) loadComments();
      syncPanel(); wake();
    }

    let loadSeq = 0;
    async function loadComments() {
      if (!state.on) return;
      const p = photos[cur], seq = ++loadSeq;
      el.list.innerHTML = ""; el.note.textContent = "Reacties laden…";
      try {
        const d = await api(`/comments?photo=${encodeURIComponent(key(p))}&client=${encodeURIComponent(clientId)}`);
        if (seq !== loadSeq) return;
        renderComments(d.comments || []);
        state.comments[key(p)] = (d.comments || []).length; paintActions(); paintTile(p); paintHead();
      } catch (e) { if (seq === loadSeq) el.note.innerHTML = `${escHtml(e.message)} <button type="button" class="retry">Opnieuw proberen</button>`; }
      syncPanel();
    }
    el.note.addEventListener("click", (e) => { if (e.target.closest(".retry")) loadComments(); });
    function renderComments(list) {
      el.list.innerHTML = commentsHtml(list);
      el.note.textContent = list.length ? "" : "Nog geen reacties. Wees de eerste!";
    }
    function commentsHtml(list) {
      return list.map((c) => `<li><span class="avatar">${escHtml(c.name.trim().charAt(0).toUpperCase())}</span>
        <div><div class="who">${escHtml(c.name)}<time datetime="${new Date(c.created).toISOString()}">${timeAgo(c.created)}</time>${c.mine ? ` <button type="button" class="del" data-id="${c.id}">Verwijder</button>` : ""}</div><p>${escHtml(c.text)}</p></div></li>`).join("");
    }

    async function removeComment(e, reload) {
      const b = e.target.closest(".del");
      if (!b || !confirm("Je reactie verwijderen?")) return;
      try { await api(`/comments/${b.dataset.id}?client=${encodeURIComponent(clientId)}`, { method: "DELETE" }); await reload(); loadStats(); } catch (err) { toast(err.message); }
    }
    el.list.addEventListener("click", (e) => removeComment(e, loadComments));

    const ask = $(".lb-ask", lb), askForm = $(".lb-ask-card", lb), panel = $(".lb-panel", lb);
    // vraag de browser de opslag (wie je bent) niet op te ruimen
    function keepStorage() { try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) { /* */ } }

    // naamplicht: zonder naam geen like of download, ook niet voor wie eerder "Niet nu" koos
    const nameless = () => !store.get("fa_name") && (SITE.naamplicht || !store.get("fa_anon"));
    let stopAsk;
    // geeft true als je door mag
    function askName() {
      return new Promise((resolve) => {
        ask.hidden = false;
        el.stage.inert = panel.inert = true;
        askForm.elements.n.value = store.get("fa_name") || "";
        const save = $('button[type="submit"]', askForm);
        save.disabled = !askForm.elements.n.value;
        askForm.elements.n.oninput = () => { save.disabled = !askForm.elements.n.value.trim(); };
        setTimeout(() => askForm.elements.n.focus(), 50);
        const done = (name, stop) => {
          ask.hidden = true;
          el.stage.inert = panel.inert = false;
          askForm.onsubmit = null; $(".skip", ask).onclick = null;
          if (name) { store.set("fa_name", name); el.form.elements.name.value = name; keepStorage(); toast(`Dank je, ${name}!`); } else if (!stop && !SITE.naamplicht) store.set("fa_anon", "1");
          paintMe();
          resolve(!stop && (!!name || !SITE.naamplicht));
        };
        stopAsk = () => done(null, true);
        askForm.onsubmit = (e) => { e.preventDefault(); done(askForm.elements.n.value.trim() || null); };
        $(".skip", ask).onclick = () => done(null);
      });
    }

    async function toggleLike() {
      if (!state.on || !ask.hidden) return;
      const p = photos[cur], k = key(p);
      const was = state.mine.has(k);
      if (!was && nameless() && !(await askName())) return;
      if (!was) { el.pop.classList.remove("go"); void el.pop.offsetWidth; el.pop.classList.add("go"); }
      was ? state.mine.delete(k) : state.mine.add(k);
      state.likes[k] = Math.max(0, (state.likes[k] || 0) + (was ? -1 : 1));
      paintActions(); paintTile(p); paintHead();
      try {
        const d = await api("/like", { method: "POST", body: { photo: k, client: clientId, name: store.get("fa_name") || "", like: !was } });
        state.likes[k] = d.count; d.liked ? state.mine.add(k) : state.mine.delete(k);
        if (d.name && d.name !== store.get("fa_name")) { store.set("fa_name", d.name); el.form.elements.name.value = d.name; }
        if (d.welcome) {
          // herkend van een ander toestel: eerdere likes van deze persoon ophalen
          toast(`Welkom terug, ${d.welcome}!`);
          loadStats();
        }
        if (ownerToken) loadWho();
      } catch (e) {
        was ? state.mine.add(k) : state.mine.delete(k);
        state.likes[k] = Math.max(0, (state.likes[k] || 0) + (was ? 1 : -1));
        toast(e.message);
      }
      paintActions(); paintTile(p); paintHead();
    }

    el.form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const f = el.form.elements, btn = $("button", el.form);
      const name = f.name.value.trim(), text = f.text.value.trim();
      if (!name || !text) return;
      store.set("fa_name", name);
      btn.disabled = true;
      const p = photos[cur];
      try {
        await api("/comments", { method: "POST", body: { photo: key(p), name, text, client: clientId, website: f.website.value } });
        f.text.value = "";
        keepStorage();
        await loadComments();
        const mine = [...el.list.children].reverse().find((li) => li.querySelector(".del"));
        if (mine) mine.classList.add("nieuw");
        loadStats();
        el.list.lastElementChild && el.list.lastElementChild.scrollIntoView({ block: "nearest", behavior: "smooth" });
      } catch (e) { toast(e.message); }
      btn.disabled = false;
    });

    /* events */
    tiles.forEach((t, id) => t.addEventListener("click", (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault(); open(photos.findIndex((p) => p.id === id));
    }));
    $(".lb-close", lb).addEventListener("click", () => close());
    lb.addEventListener("pointerdown", killFly);

    // veldgids: "22 soorten" klapt de lijst open; een soort aantikken opent die foto
    const spLink = $(".sp-link"), gids = $("#veldgids");
    if (spLink && gids) {
      spLink.addEventListener("click", () => {
        gids.hidden = !gids.hidden;
        spLink.setAttribute("aria-expanded", String(!gids.hidden));
      });
      $$("a[data-id]", gids).forEach((a) => a.addEventListener("click", (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
        e.preventDefault(); open(photos.findIndex((p) => p.id === a.dataset.id), false, a);
      }));
    }
    $(".lb-pclose", lb).addEventListener("click", () => setPanel(null));
    // pijlen/toetsen: soepel naar de volgende foto schuiven (snel achter elkaar klikken telt op)
    let want = null, wantT = 0;
    function go(dir) {
      const from = want ?? cur, to = Math.max(0, Math.min(photos.length - 1, from + dir));
      if (to === from) return;
      want = to; clearTimeout(wantT); wantT = setTimeout(() => (want = null), 700);
      el.track.scrollTo({ left: to * step(), behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }
    el.prev.addEventListener("click", () => go(-1));
    el.next.addEventListener("click", () => go(1));
    el.like.addEventListener("click", () => toggleLike());
    $(".lb-me", lb).addEventListener("click", (e) => { if (e.target.closest("button")) askName(); });
    el.talk.addEventListener("click", () => setPanel(panelMode === "talk" ? null : "talk"));
    el.info.addEventListener("click", () => setPanel(panelMode === "info" ? null : "info"));
    el.more.addEventListener("click", () => { el.menu.hidden = !el.menu.hidden; el.more.setAttribute("aria-expanded", String(!el.menu.hidden)); });
    el.menu.addEventListener("click", (e) => {
      const b = e.target.closest("button"); if (!b) return;
      el.menu.hidden = true; el.more.setAttribute("aria-expanded", "false");
      if (b.dataset.do === "share") el.share.click(); else setPanel("info");
    });
    lb.addEventListener("pointerdown", (e) => { if (!el.menu.hidden && !e.target.closest(".lb-menu, .more")) { el.menu.hidden = true; el.more.setAttribute("aria-expanded", "false"); } }, true);
    // telefoon: het vel wegslepen aan de kop
    {
      const head = $(".lb-panel-head", lb);
      let y0 = null, dy = 0;
      head.addEventListener("touchstart", (e) => { if (!narrow() || e.target.closest("button")) return; y0 = e.touches[0].clientY; dy = 0; panel.style.transition = "none"; }, { passive: true });
      head.addEventListener("touchmove", (e) => { if (y0 === null) return; dy = Math.max(0, e.touches[0].clientY - y0); panel.style.transform = `translateY(${dy}px)`; }, { passive: true });
      const end = () => { if (y0 === null) return; y0 = null; panel.style.transition = ""; panel.style.transform = ""; if (dy > 60) setPanel(null); };
      head.addEventListener("touchend", end); head.addEventListener("touchcancel", end);
    }
    // toetsenbord op telefoon: het vel blijft erboven staan
    if (window.visualViewport) {
      const vv = window.visualViewport;
      const kb = () => { if (lb.hidden) return; const k = Math.round(window.innerHeight - vv.height - vv.offsetTop); lb.style.setProperty("--kb", `${k > 80 ? k : 0}px`); };
      vv.addEventListener("resize", kb); vv.addEventListener("scroll", kb);
    }
    const shareAlbum = $("#share-album");
    if (shareAlbum) shareAlbum.addEventListener("click", async () => {
      if (navigator.share) { try { await navigator.share({ title: A.title, url: A.url }); } catch (e) { /* geannuleerd */ } return; }
      try { await navigator.clipboard.writeText(A.url); toast("Link gekopieerd"); } catch (e) { prompt("Kopieer de link:", A.url); }
    });
    // iPhone/iPad: een download belandt in Bestanden; via het deelmenu kan het naar Foto's ("Bewaar afbeelding")
    const iOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const logDownload = (k) => api("/download", { method: "POST", body: { photo: k, client: clientId, name: store.get("fa_name") || "" } }).catch(() => {});
    const fileName = (p) => `${A.dl}_${p.id}.${p.film ? "mp4" : "jpg"}`;
    const viaMenu = iOS && navigator.canShare;
    const files = new Map(); // klaargezette bestanden: het deelmenu mag alleen vlak na een tik open
    function fileOf(p) {
      if (!files.has(p.id)) {
        const f = fetch(src(p, "lg")).then((r) => { if (!r.ok) throw new Error("niet geladen"); return r.blob(); }).then((b) => new File([b], fileName(p), { type: p.film ? "video/mp4" : "image/jpeg" }));
        f.catch(() => files.delete(p.id));
        files.set(p.id, f);
      }
      return files.get(p.id);
    }
    // geeft true als de foto's bewaard zijn (of aan het downloaden)
    async function savePhotos(ps) {
      if (viaMenu) {
        toast(ps.length > 1 ? (ps.some((p) => p.film) ? "Ophalen… kies daarna ‘Bewaar’" : "Foto's ophalen… kies daarna ‘Bewaar afbeeldingen’") : `${soort(ps[0])} ophalen… kies daarna ‘Bewaar ${ps[0].film ? "video" : "afbeelding"}’`);
        try {
          const list = await Promise.all(ps.map(fileOf));
          if (!navigator.canShare({ files: list })) throw new Error("kan niet delen");
          await navigator.share({ files: list });
          return true;
        } catch (err) {
          if (err && err.name === "AbortError") return false; // zelf geannuleerd
          if (err && err.name === "NotAllowedError") { toast("Tik nog een keer op Opslaan"); return false; } // ophalen duurde te lang; nu staan ze klaar
        }
      }
      for (const [n, p] of ps.entries()) {
        if (n) await new Promise((r) => setTimeout(r, 400)); // de browser slaat downloads over die tegelijk komen
        const a = document.createElement("a"); a.href = src(p, "lg"); a.download = fileName(p); document.body.append(a); a.click(); a.remove();
      }
      toast(ps.length > 1 ? "Je favorieten worden opgeslagen bij je downloads" : `${soort(ps[0])} wordt opgeslagen bij je downloads`);
      return true;
    }
    el.dl.addEventListener("click", async (e) => {
      const log = state.on && DOWNLOADS, p = photos[cur];
      const needName = log && nameless(); // eerst vragen wie je bent, dan pas downloaden
      if (!needName && !viaMenu) { if (log) logDownload(key(p)); return toast(`${soort(p)} wordt opgeslagen bij je downloads`); } // gewone download via de link
      e.preventDefault();
      if (viaMenu) fileOf(p).catch(() => {}); // alvast ophalen terwijl je je naam typt
      if (needName && !(await askName())) return;
      if (await savePhotos([p]) && log) logDownload(key(p));
    });

    /* einde van het album: jouw favorieten in één keer opslaan */
    const favs = $("#favorieten");
    const myPhotos = () => photos.filter((p) => state.mine.has(key(p)));
    function paintFavs() {
      if (!favs) return;
      const ps = myPhotos(), k = ps.map((p) => p.id).join();
      favs.hidden = !ps.length;
      if (favs.dataset.k === k) return;
      favs.dataset.k = k;
      $("h2", favs).textContent = ps.length === 1 ? "Jouw favoriet" : `Jouw ${ps.length} favorieten`;
      $(".fotos", favs).innerHTML = ps.map((p) => `<a href="#${escHtml(p.id)}" data-id="${escHtml(p.id)}"><img src="${src(p, "sm")}" alt="${soort(p)} ${photos.indexOf(p) + 1}" loading="lazy"></a>`).join("");
      $("button span", favs).textContent = ps.length === 1 ? "Sla hem op" : `Sla ze alle ${ps.length} op`;
    }
    if (favs) {
      $(".fotos", favs).addEventListener("click", (e) => {
        const a = e.target.closest("a"); if (!a) return;
        e.preventDefault(); open(photos.findIndex((p) => p.id === a.dataset.id));
      });
      const b = $("button", favs);
      b.addEventListener("click", async () => {
        const ps = myPhotos();
        if (SITE.naamplicht && nameless()) { open(photos.indexOf(ps[0])); if (!(await askName())) return; } // het naamvenster hoort bij de grote foto
        b.disabled = true;
        const ok = await savePhotos(ps);
        b.disabled = false;
        if (ok && state.on && DOWNLOADS) for (const p of ps) await logDownload(key(p));
      });
      if (viaMenu && "IntersectionObserver" in window) new IntersectionObserver(([x]) => { if (x.isIntersecting) myPhotos().forEach((p) => fileOf(p).catch(() => {})); }).observe(b);
    }

    /* gastenboek: berichten bij het hele album (gewone reacties, met "gastenboek" als foto) */
    const guest = $("#gastenboek");
    if (guest && state.on && COMMENTS) {
      const gKey = `${A.slug}/gastenboek`, list = $(".lb-comments", guest), note = $(".lb-note", guest), form = $("form", guest), f = form.elements;
      const named = () => { const n = store.get("fa_name") || ""; f.name.value = n; f.name.hidden = !!n; form.classList.toggle("named", !!n); };
      const load = async () => {
        try {
          const d = await api(`/comments?photo=${encodeURIComponent(gKey)}&client=${encodeURIComponent(clientId)}`);
          list.innerHTML = commentsHtml(d.comments || []); note.textContent = "";
        } catch (e) { note.innerHTML = `${escHtml(e.message)} <button type="button" class="retry">Opnieuw proberen</button>`; }
      };
      guest.hidden = false; named(); load();
      form.addEventListener("focusin", named); // naam intussen bij een foto ingevuld
      note.addEventListener("click", (e) => { if (e.target.closest(".retry")) load(); });
      list.addEventListener("click", (e) => removeComment(e, load));
      form.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const name = f.name.value.trim(), text = f.text.value.trim(), btn = $("button", form);
        if (!name || !text) return;
        btn.disabled = true;
        try {
          await api("/comments", { method: "POST", body: { photo: gKey, name, text, client: clientId, website: f.website.value } });
          store.set("fa_name", name); f.text.value = ""; keepStorage(); named(); toast(`Dank je, ${name}!`);
          await load(); loadStats();
        } catch (e) { toast(e.message); }
        btn.disabled = false;
      });
    }
    el.share.addEventListener("click", async () => {
      const url = A.url + `#${photos[cur].id}`;
      if (navigator.share) { try { await navigator.share({ title: A.title, url }); } catch (e) { /* geannuleerd */ } return; }
      try { await navigator.clipboard.writeText(url); toast("Link gekopieerd"); } catch (e) { prompt("Kopieer de link:", url); }
    });
    // tijdens het schuiven de huidige foto bijhouden
    let lastW = 0;
    el.track.addEventListener("scroll", () => {
      if (lb.hidden) return;
      const i = indexAt();
      if (i !== cur) show(i);
    }, { passive: true });
    // breedte verandert (draaien, paneel op desktop): op dezelfde foto blijven
    if ("ResizeObserver" in window) new ResizeObserver(() => {
      const w = el.track.clientWidth;
      if (!lb.hidden && w && w !== lastW) { lastW = w; zReset(false); el.track.scrollLeft = cur * step(); }
    }).observe(el.track);

    /* zoomen zoals in Foto's: knijpen, dubbeltik (in/uit), ingezoomd slepen; de browser-zoom vocht met het vegen */
    const Z = { s: 1, x: 0, y: 0, img: null, base: null, pts: new Map(), moved: false, lastTap: 0, tapX: 0, tapY: 0 };
    function zApply(anim) {
      if (!Z.img) return;
      Z.img.style.transition = anim ? "transform .28s cubic-bezier(.2, .8, .2, 1)" : "none";
      Z.img.style.transform = Z.s > 1.001 ? `translate(${Z.x}px, ${Z.y}px) scale(${Z.s})` : "";
      lb.classList.toggle("zoomed", Z.s > 1.001);
    }
    function zClamp() {
      // ingezoomd: de foto vult het vlak (geen lege randen); kleiner dan het vlak: gecentreerd
      // het beeldvak is groter dan de foto zelf (object-fit: contain): reken met de echte foto erbinnen
      const S = Z.img.parentElement.getBoundingClientRect(), B = Z.base;
      const aw = +Z.img.getAttribute("width"), ah = +Z.img.getAttribute("height"), k = Math.min(B.width / aw, B.height / ah);
      const cw = aw * k, ch = ah * k, ox = (B.width - cw) / 2, oy = (B.height - ch) / 2;
      const fit = (lo, size, rlo, rsize, t) => {
        const w = rsize * Z.s;
        return w <= size ? lo + (size - w) / 2 - rlo : Math.min(lo - rlo, Math.max(lo + size - rlo - w, t));
      };
      Z.x = fit(S.left, S.width, B.left + Z.s * ox, cw, Z.x);
      Z.y = fit(S.top, S.height, B.top + Z.s * oy, ch, Z.y);
    }
    function zReset(anim) {
      if (Z.img) { Z.s = 1; Z.x = Z.y = 0; zApply(anim); }
      Z.img = null; Z.pts.clear(); lb.classList.remove("zoomed");
    }
    function zBegin(img) {
      if (Z.img !== img) { zReset(false); Z.img = img; img.style.transformOrigin = "0 0"; }
      if (Z.s <= 1.001) { img.style.transform = ""; Z.base = img.getBoundingClientRect(); }
    }
    function zTo(s, mx, my, anim) {
      if (photos[cur].film) return; // een filmpje heeft zijn eigen knoppen
      s = Math.min(4, Math.max(1, s));
      const px = (mx - Z.base.left - Z.x) / Z.s, py = (my - Z.base.top - Z.y) / Z.s;
      Z.s = s; Z.x = mx - Z.base.left - s * px; Z.y = my - Z.base.top - s * py;
      zClamp(); zApply(anim);
    }
    const isZoomed = () => Z.s > 1.01;
    el.track.addEventListener("pointerdown", (e) => {
      const img = e.target.closest(".lb-img");
      if (e.pointerType === "touch" || !img || img !== imgs[cur] || (e.pointerType === "mouse" && e.button !== 0)) return;
      zBegin(img);
      Z.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      Z.moved = false;
      if (isZoomed()) { try { img.setPointerCapture(e.pointerId); } catch (err) { /* */ } }
    });
    el.track.addEventListener("pointermove", (e) => {
      const p = Z.pts.get(e.pointerId);
      if (!p || !Z.img) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      if (Math.abs(dx) + Math.abs(dy) > 3) Z.moved = true;
      if (isZoomed()) { Z.x += dx; Z.y += dy; zClamp(); zApply(false); }
    });
    // dubbeltik/dubbelklik: inzoomen op die plek, nog een keer: uitzoomen (true = afgehandeld)
    function tapAt(x, y) {
      const now = Date.now();
      if (now - Z.lastTap < 320 && Math.hypot(x - Z.tapX, y - Z.tapY) < 40) {
        Z.lastTap = 0;
        if (isZoomed()) zReset(true); else { zBegin(imgs[cur]); zTo(2.5, x, y, true); }
        return true;
      }
      Z.lastTap = now; Z.tapX = x; Z.tapY = y;
      return false;
    }
    const zEnd = (e) => {
      if (!Z.pts.delete(e.pointerId) || !Z.img) return;
      if (e.type === "pointerup" && !Z.moved && tapAt(e.clientX, e.clientY)) return;
      if (Z.s < 1.05 && Z.s !== 1) zReset(true);
    };
    el.track.addEventListener("pointerup", zEnd);
    el.track.addEventListener("pointercancel", zEnd);
    el.track.addEventListener("gesturestart", (e) => e.preventDefault()); // iOS: niet de hele pagina laten zoomen
    // Mac-trackpad (knijpen = ctrl + scroll)
    el.track.addEventListener("wheel", (e) => {
      if (!e.ctrlKey || !imgs[cur] || !imgs[cur].src) return;
      e.preventDefault();
      zBegin(imgs[cur]);
      zTo(Z.s * Math.exp(-e.deltaY / 100), e.clientX, e.clientY, false);
      if (Z.s < 1.02) zReset(false);
    }, { passive: false });

    // aanraken (telefoon): knijpen, dubbeltik, slepen als ingezoomd en omlaag vegen om te sluiten.
    // Via touch-events: die komen ook door terwijl de schuifbaan nog naloopt na het opzij vegen
    // (pointer-events hield de browser dan vast, waardoor knijpen vaak niet werkte).
    const fig = $(".lb-fig", lb);
    let tapT;
    const T = { mode: null, x: 0, y: 0, sx: 0, sy: 0, t: 0, moved: false, start: null };
    const two = (ts) => ({ x: (ts[0].clientX + ts[1].clientX) / 2, y: (ts[0].clientY + ts[1].clientY) / 2, d: Math.hypot(ts[0].clientX - ts[1].clientX, ts[0].clientY - ts[1].clientY) || 1 });
    function settle() { const i = indexAt(); if (i !== cur) show(i); el.track.scrollLeft = cur * step(); }
    function dismissMove(dy, dx) {
      const p = Math.min(1, Math.max(0, dy) / 420);
      fig.style.transition = "none";
      fig.style.transform = `translate(${dx * 0.35}px, ${Math.max(0, dy)}px) scale(${1 - p * 0.22})`;
      lb.style.setProperty("--dp", p.toFixed(3));
    }
    function dismissReset(anim) {
      fig.style.transition = anim ? "transform .32s cubic-bezier(.2, .8, .2, 1)" : "none";
      fig.style.transform = "";
      lb.style.removeProperty("--dp");
    }
    function dismissOut() {
      if (!close()) { // geen plek in beeld om naar terug te gaan: omlaag weg
        fig.style.transition = "transform .26s cubic-bezier(.4, 0, .8, .6)";
        fig.style.transform = `translateY(${Math.round(innerHeight * 0.55)}px) scale(.72)`;
      }
      lb.style.setProperty("--dp", "1");
      setTimeout(() => dismissReset(false), 300);
    }
    el.stage.addEventListener("touchstart", (e) => {
      if (lb.hidden || e.target.closest(".lb-bar, .lb-top, .lb-nav")) return;
      if (e.touches.length >= 2) {
        if (!imgs[cur] || !imgs[cur].src) return;
        if (T.mode === "dismiss") dismissReset(true);
        lb.classList.add("pinching"); // schuifbaan meteen stil: tweede vinger = zoomen, niet scrollen
        settle(); zBegin(imgs[cur]);
        const m = two(e.touches);
        T.mode = "pinch"; T.start = { d: m.d, s: Z.s }; T.moved = true;
        return;
      }
      const t = e.touches[0];
      T.x = T.sx = t.clientX; T.y = T.sy = t.clientY; T.t = Date.now(); T.moved = false;
      T.mode = isZoomed() ? "pan" : "maybe";
      if (T.mode === "pan") zBegin(imgs[cur]);
    }, { passive: true });
    el.stage.addEventListener("touchmove", (e) => {
      if (!T.mode) return;
      if (T.mode === "pinch") {
        if (e.touches.length >= 2) { const m = two(e.touches); zTo(T.start.s * m.d / T.start.d, m.x, m.y, false); }
        return;
      }
      const t = e.touches[0], dx = t.clientX - T.x, dy = t.clientY - T.y;
      T.x = t.clientX; T.y = t.clientY;
      if (Math.abs(t.clientX - T.sx) + Math.abs(t.clientY - T.sy) > 8) T.moved = true;
      if (T.mode === "pan") { Z.x += dx; Z.y += dy; zClamp(); zApply(false); return; }
      if (T.mode === "maybe" && T.moved) {
        const ddx = t.clientX - T.sx, ddy = t.clientY - T.sy;
        T.mode = ddy > 0 && ddy > Math.abs(ddx) * 1.3 ? "dismiss" : "swipe";
      }
      if (T.mode === "dismiss") dismissMove(t.clientY - T.sy, t.clientX - T.sx);
    }, { passive: true });
    el.stage.addEventListener("touchend", (e) => {
      if (!T.mode) return;
      if (T.mode === "pinch") {
        if (e.touches.length >= 2) return;
        lb.classList.remove("pinching");
        if (Z.s < 1.05) zReset(true);
        if (e.touches.length === 1 && isZoomed()) { T.mode = "pan"; T.x = e.touches[0].clientX; T.y = e.touches[0].clientY; } else T.mode = null;
        return;
      }
      if (e.touches.length) return;
      const t = e.changedTouches[0];
      if (T.mode === "dismiss") {
        const dy = t.clientY - T.sy, v = dy / Math.max(1, Date.now() - T.t);
        if (dy > 110 || (v > 0.6 && dy > 40)) dismissOut(); else dismissReset(true);
      } else if (!T.moved && panelMode && narrow()) setPanel(null);
      else if (!T.moved) {
        clearTimeout(tapT);
        // enkele tik (geen dubbeltik) met de telefoon dwars: knoppen weg of terug
        if (!(e.target.closest(".lb-img") && tapAt(t.clientX, t.clientY)) && land.matches)
          tapT = setTimeout(() => { if (lb.classList.contains("bare")) wake(); else { clearTimeout(bareT); lb.classList.add("bare"); } }, 330);
      }
      T.mode = null;
    });
    el.stage.addEventListener("touchcancel", () => {
      if (T.mode === "dismiss") dismissReset(true);
      lb.classList.remove("pinching");
      T.mode = null;
    });

    document.addEventListener("keydown", (e) => {
      if (lb.hidden) return;
      if (!ask.hidden) { if (e.key === "Escape") $(".skip", ask).click(); return; }
      if (e.target.closest("input, textarea")) return;
      if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "Escape") { if (!el.menu.hidden) el.menu.hidden = true; else if (isZoomed()) zReset(true); else if (panelMode && narrow()) setPanel(null); else close(); }
      else if (e.key.toLowerCase() === "l") toggleLike();
    });
    window.addEventListener("popstate", (e) => {
      if (!ask.hidden) stopAsk(); // terug tijdens de naamvraag: geen like of download
      const i = photos.findIndex((p) => `#${p.id}` === location.hash);
      if (closing && i >= 0) { history.back(); return; }
      closing = false;
      const link = i >= 0 && !e.state; // een melding of link, niet de terug- of vooruitknop
      if (link) history.replaceState({ lb: 1 }, "", location.hash);
      if (panelPushed && !lb.hidden && !link) { // terug met het vel open: alleen het vel dicht
        panelPushed = false; setPanel(null, true, true);
        try { history.replaceState(history.state, "", `#${photos[cur].id}`); } catch (e) { /* */ }
        return;
      }
      if (i < 0) {
        pushed = false; close(true);
        setTimeout(() => { if (lb.hidden) history.scrollRestoration = "auto"; }, 500); // later, want Safari zet de oude plek pas hierna terug
      } else if (lb.hidden) { pushed = true; open(i); } else show(i, true);
    });

    loadStats();
    loadWho();
    const start = photos.findIndex((p) => `#${p.id}` === location.hash);
    if (start >= 0) {
      history.replaceState(null, "", location.pathname + location.search);
      open(start, true);
    }
  }

  /* ------------------------------------------------------------ beheerknop (alleen op gekoppeld toestel van Glenn) */
  function initOwnerBar() {
    const token = store.get("fa_owner");
    const bar = $(".topbar-in");
    if (!token || !API || !bar) return;
    const root = document.body.classList.contains("page-album") ? "../../" : "";
    const right = document.createElement("div");
    right.className = "top-actions";
    const a = document.createElement("a");
    a.className = "owner-btn";
    a.href = `${root}beheer/`;
    a.setAttribute("aria-label", "Beheer");
    a.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15L6 16zM10 20.5a2 2 0 0 0 4 0"/></svg><span>Beheer</span><i class="dot" hidden></i>`;
    right.append(a);
    bar.append(right);
    const since = store.get("fa_seen") || "0";
    fetch(`${API}/owner/activity?since=${encodeURIComponent(since)}`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        const n = (d.likes || 0) + (d.comments || 0) + (d.downloads || 0);
        const dot = $(".dot", a);
        dot.hidden = n === 0;
        dot.textContent = n > 99 ? "99+" : String(n);
        a.setAttribute("aria-label", n ? `Beheer, ${n} nieuw` : "Beheer");
      })
      .catch(() => {});
  }
  initOwnerBar();

  if (document.body.classList.contains("page-home")) initHome();
  if (document.body.classList.contains("page-album")) initAlbum();
})();
