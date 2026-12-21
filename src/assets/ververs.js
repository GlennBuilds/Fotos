/* Fotoalbum — ververst een pagina als er een nieuwere versie online staat (albums, homepage en beheer) */
(() => {
  "use strict";
  try {
    const y = sessionStorage.getItem("fa_y");
    if (y) { sessionStorage.setItem("fa_y", ""); addEventListener("load", () => scrollTo(0, +y)); }
  } catch (e) { /* */ }

  // Nieuwere versie van de site online? Dan meteen verversen. (GitHub bewaart pagina's anders tot 10 minuten.)
  try {
    const u = new URL(location.href);
    if (u.searchParams.has("v")) { u.searchParams.delete("v"); history.replaceState(history.state, "", u.pathname + u.search + u.hash); }
  } catch (e) { /* */ }
  const me = JSON.parse(document.querySelector("#site-data").textContent).v || "", s = document.currentScript;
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
        if (document.documentElement.classList.contains("lb-open") || [...document.querySelectorAll("textarea, input")].some((x) => x.value && x.type !== "hidden" && x.name !== "website" && !["name", "n"].includes(x.name))) { setTimeout(run, 30000); return; } // niet midden in iets; straks nog eens kijken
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
        try { sessionStorage.setItem("fa_y", String(window.scrollY)); } catch (e) { /* */ }
        const next = new URL(location.href);
        next.searchParams.set("v", `${d.v}.${Date.now().toString(36)}`);
        location.replace(next.href);
      })
      .catch(() => { busy = false; });
  };
  run();
  document.addEventListener("visibilitychange", run);
})();
