const $ = (sel, root = document) => root.querySelector(sel);
const WEEKDAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const AIRPORTS = {
  MPL: "Montpellier", MRS: "Marsella", FNI: "Nîmes", BZR: "Béziers", TLN: "Toulon", AVN: "Aviñón",
  CCF: "Carcassonne", PGF: "Perpiñán", NCE: "Niza", TLS: "Toulouse",
};
const TOKEN_KEY = "fd-admin-token";

const state = { token: "", origins: [], watches: [], names: { ...AIRPORTS }, dests: [], editingId: null, openRefs: null };

// ───────────────────────── utilidades ─────────────────────────

function store(op, value) {
  try {
    if (op === "get") return localStorage.getItem(TOKEN_KEY) ?? "";
    if (op === "set") localStorage.setItem(TOKEN_KEY, value);
    if (op === "del") localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Sin almacenamiento: la contraseña no se recuerda entre visitas.
  }
  return "";
}

function fmtDay(isoOrDate) {
  const d = isoOrDate.slice(0, 10);
  const wd = WEEKDAYS[new Date(`${d}T12:00:00Z`).getUTCDay()];
  return `${wd} ${d.slice(8, 10)}/${d.slice(5, 7)}`;
}
const fmtDate = (iso) => `${fmtDay(iso)} · ${iso.slice(11, 16)}`;
const stopsText = (n) => (n === 0 ? "directo" : `${n} escala${n > 1 ? "s" : ""}`);
const safeHref = (url) => (typeof url === "string" && url.startsWith("https://") ? url : "");

function googleFlights(o, d, dep, ret) {
  const q = `Flights from ${o} to ${d} on ${dep.slice(0, 10)} through ${ret.slice(0, 10)}`;
  return `https://www.google.com/travel/flights?q=${encodeURIComponent(q)}&curr=EUR&hl=es`;
}

function timeAgo(iso) {
  if (!iso) return "todavía sin comprobar";
  const min = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (min < 1) return "comprobada ahora mismo";
  if (min < 60) return `comprobada hace ${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `comprobada hace ${h} h` : `comprobada hace ${Math.round(h / 24)} días`;
}

async function api(path, { method = "GET", body, auth = false } = {}) {
  const headers = {};
  if (auth) headers.Authorization = `Bearer ${state.token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

/** Nombre de la ciudad si lo conocemos; si no, el código. */
const city = (code) => state.names[code] ?? code;
const cityList = (codes) => [...new Set(codes.map(city))].join(", ");
const routeText = (o, d) => `${city(o)} → ${city(d)}`;
const codeName = (origins, dests) => `${origins.join(", ")} → ${dests.length ? dests.join(", ") : "cualquier destino"}`;
/** Nombre que se muestra: el que pusiste, o las ciudades si era el automático con códigos. */
const watchTitle = (w) =>
  w.name === codeName(w.origins, w.destinations) ? `${cityList(w.origins)} → ${w.destinations.length ? cityList(w.destinations) : "cualquier destino"}` : w.name;

// ───────────────────────── sesión ─────────────────────────

function setLoggedIn(on) {
  $("#login-form").hidden = on;
  $("#watches-area").hidden = !on;
  $("#logout").hidden = !on;
}

async function login(token) {
  state.token = token;
  try {
    await loadWatches();
    store("set", token);
    setLoggedIn(true);
    $("#login-error").hidden = true;
    return true;
  } catch (e) {
    state.token = "";
    setLoggedIn(false);
    if (e.status === 401 || e.status === 503) {
      $("#login-error").textContent = e.message;
      $("#login-error").hidden = false;
    }
    return false;
  }
}

// ───────────────────────── alertas ─────────────────────────

async function loadWatches() {
  const { watches, names } = await api("/api/watches", { auth: true });
  state.watches = watches;
  Object.assign(state.names, names);
  renderWatches();
}

function renderWatches() {
  const list = $("#watch-list");
  list.replaceChildren();
  const active = state.watches.filter((w) => w.active).length;
  $("#watches-status").textContent = state.watches.length
    ? `${state.watches.length} alerta${state.watches.length > 1 ? "s" : ""} · ${active} activa${active === 1 ? "" : "s"} · se comprueban cada hora`
    : "Aún no tienes alertas. Crea una y el bot te avisará por Telegram.";
  for (const w of state.watches) list.append(watchCard(w));
}

function watchCard(w) {
  const node = $("#watch-card").content.cloneNode(true);
  const card = $(".watch", node);
  card.dataset.id = w.id;
  if (!w.active) card.classList.add("is-paused");

  const title = watchTitle(w);
  const route = `${cityList(w.origins)} → ${w.destinations.length ? cityList(w.destinations) : "cualquier destino"}`;
  $(".watch-name", node).textContent = title;
  $(".watch-route", node).textContent = `Desde ${cityList(w.origins)}`;
  $(".watch-route", node).hidden = title === route;
  $(".kind", node).hidden = true;
  $(".paused", node).hidden = w.active;

  const flex = (n) => (n ? ` ±${n}` : "");
  const nights = `${w.nightsMin === w.nightsMax ? w.nightsMin : `${w.nightsMin}–${w.nightsMax}`} noches`;
  const dates =
    w.dateMode === "range"
      ? [`salida desde el ${fmtDay(w.departDate)}, de vuelta antes del ${fmtDay(w.returnDate)}`, nights]
      : w.dateMode === "flexible"
        ? [`cualquier fecha en los próximos ${w.horizonMonths} meses`, nights]
        : [`ida ${fmtDay(w.departDate)}${flex(w.departFlex)}`, `vuelta ${fmtDay(w.returnDate)}${flex(w.returnFlex)}`];
  const when = [];
  if (w.maxPrice) when.push(`por debajo de ${w.maxPrice} €`);
  if (w.refThreshold) when.push(`por debajo de ${w.refThreshold} € (tus referencias −${w.refDiscount} %)`);
  const criteria = [
    ...dates,
    when.length ? `avisa ${when.join(" o ")}` : "avisa de nuevos mínimos",
    w.maxStops === 0 ? "solo directos" : `hasta ${stopsText(w.maxStops)}`,
  ];
  $(".watch-criteria", node).textContent = criteria.join(" · ");

  const [best, ...rest] = w.results;
  if (best) {
    $(".best-price", node).textContent = `${best.price} €`;
    const limit = Math.max(w.maxPrice ?? 0, w.refThreshold ?? 0);
    if (limit && best.price <= limit) $(".best-price", node).classList.add("is-good");
    $(".best-detail", node).textContent =
      `${routeText(best.origin, best.destination)} · ${best.airline || "—"} · ${fmtDay(best.departAt)} → ${fmtDay(best.returnAt)} · ${stopsText(Math.max(best.transfers, best.returnTransfers))}`;
    for (const r of [best, ...rest].slice(0, 5)) $(".results", node).append(resultRow(r));
  } else {
    $(".best", node).hidden = true;
    $(".results", node).hidden = true;
    $(".watch-empty", node).hidden = false;
    $(".watch-empty", node).textContent = w.lastCheckedAt
      ? w.dateMode !== "fixed"
        ? "Sin vuelos guardados para este destino todavía. Los datos se renuevan con las búsquedas de otros viajeros; prueba también a añadir hubs como BCN, MAD o PAR."
        : "Sin vuelos en esas fechas por ahora. Los datos de precios se renuevan con las búsquedas de otros viajeros; vuelve a mirar en unas horas o amplía el margen de días."
      : "Buscando…";
  }

  if (w.lastError) {
    $(".watch-error", node).hidden = false;
    $(".watch-error", node).textContent = `Último error: ${w.lastError}`;
  }
  $(".checked", node).textContent = timeAgo(w.lastCheckedAt);
  $('[data-act="toggle"]', node).textContent = w.active ? "Pausar" : "Activar";

  renderRefs(card, w);
  renderCalendar(card, w);
  loadSparkline(card, w.id);
  return node;
}

const MONTH_FMT = new Intl.DateTimeFormat("es", { month: "long", year: "numeric", timeZone: "UTC" });

function shiftDay(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Calendario de precios: el viaje más barato por día de salida, coloreado por quintiles. */
function renderCalendar(card, w) {
  const cal = w.calendar;
  const box = $(".cal-box", card);
  const days = cal?.days ?? [];
  if (!days.length) {
    $(".cal-sum", box).textContent = w.lastCheckedAt ? "· sin datos todavía" : "";
    $(".cal-note", box).textContent =
      "Aún no hay precios guardados para estas fechas. Se irá rellenando con cada comprobación.";
    $(".cal-legend", box).hidden = true;
    return;
  }

  // Quintiles por posición: 5 = el 20 % más barato.
  const sorted = days.map((d) => d.price).sort((a, b) => a - b);
  const bin = (price) => 5 - Math.min(4, Math.floor((sorted.indexOf(price) / sorted.length) * 5));
  const min = sorted[0];
  const byDate = new Map(days.map((d) => [d.date, d]));
  const fixed = w.dateMode === "fixed";
  const winFrom = fixed ? shiftDay(w.departDate, -w.departFlex) : "";
  const winTo = fixed ? shiftDay(w.departDate, w.departFlex) : "";
  $(".cal-key", box).hidden = !fixed;
  const today = new Date().toISOString().slice(0, 10);

  $(".cal-sum", box).textContent = `· desde ${min} €`;
  $(".cal-note", box).textContent =
    `Precio ida y vuelta más barato saliendo cada día, para estancias de ${cal.nightsMin}–${cal.nightsMax} noches${w.maxStops === 0 ? ", solo directos" : `, hasta ${stopsText(w.maxStops)}`}. Pulsa un día para verlo en Google Flights.`;

  const wrap = $(".cal-months", box);
  wrap.replaceChildren();
  for (const month of cal.months) {
    const m = document.createElement("div");
    m.className = "cal-month";
    const h = document.createElement("h4");
    const label = MONTH_FMT.format(new Date(`${month}-01T00:00:00Z`));
    h.textContent = label.charAt(0).toUpperCase() + label.slice(1); // "Diciembre de 2026"
    const grid = document.createElement("div");
    grid.className = "cal-grid";
    for (const wd of ["L", "M", "X", "J", "V", "S", "D"]) {
      const c = document.createElement("span");
      c.className = "cal-wd";
      c.textContent = wd;
      grid.append(c);
    }
    const first = new Date(`${month}-01T00:00:00Z`);
    const offset = (first.getUTCDay() + 6) % 7; // lunes = 0
    for (let i = 0; i < offset; i++) grid.append(document.createElement("span"));
    const daysInMonth = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();

    for (let n = 1; n <= daysInMonth; n++) {
      const date = `${month}-${String(n).padStart(2, "0")}`;
      const d = byDate.get(date);
      const cell = document.createElement(d ? "a" : "span");
      cell.className = "cal-day";
      if (fixed && date >= winFrom && date <= winTo) cell.classList.add("in-window");
      const num = document.createElement("span");
      num.className = "cal-n";
      num.textContent = String(n);
      cell.append(num);
      if (d) {
        cell.classList.add(`b${bin(d.price)}`);
        const price = document.createElement("span");
        price.className = "cal-p";
        price.textContent = `${d.price}€`;
        cell.append(price);
        if (d.price === min) {
          cell.classList.add("is-min");
          const tag = document.createElement("span");
          tag.className = "cal-min";
          tag.textContent = "mín";
          cell.append(tag);
        }
        const info = `${fmtDay(d.date)} → ${fmtDay(d.returnAt)} · ${d.nights} noche${d.nights === 1 ? "" : "s"} · ${d.price} € · ${routeText(d.origin, d.destination)} · ${d.airline || "—"} · ${stopsText(d.stops)}`;
        cell.title = info;
        cell.setAttribute("aria-label", info);
        cell.href = googleFlights(d.origin, d.destination, d.date, d.returnAt);
        cell.target = "_blank";
        cell.rel = "noopener";
      } else if (date < today) {
        cell.classList.add("is-past");
      }
      grid.append(cell);
    }
    m.append(h, grid);
    wrap.append(m);
  }
}

/** Precios de referencia que apuntas a mano. */
function renderRefs(card, w) {
  const box = $(".refs-box", card);
  const refs = w.refs ?? [];
  $(".refs-sum", box).textContent = refs.length
    ? `· ${refs.length} precio${refs.length > 1 ? "s" : ""} · mediana ${Math.round(w.refMedian)} €`
    : "· ninguno todavía";
  $(".refs-note", box).textContent = refs.length
    ? `Te aviso si encuentro algo por debajo de ${w.refThreshold} € (−${w.refDiscount} % de tu mediana).`
    : "Apunta precios que veas en otras webs, agencias o aerolíneas para este viaje. Con ellos calculo tu «precio normal» y te aviso cuando algo baje claramente.";
  const list = $(".refs-list", box);
  list.replaceChildren();
  for (const r of refs) {
    const li = document.createElement("li");
    const txt = document.createElement("span");
    txt.textContent = `${r.price} € · ${fmtDay(r.seen_on)}${r.note ? ` · ${r.note}` : ""}`;
    const del = document.createElement("button");
    del.type = "button";
    del.className = "link-btn";
    del.dataset.refId = r.id;
    del.textContent = "quitar";
    del.setAttribute("aria-label", `Quitar referencia de ${r.price} €`);
    li.append(txt, del);
    list.append(li);
  }
  const form = $(".refs-form", box);
  form.elements.seenOn.max = new Date().toISOString().slice(0, 10);
  if (state.openRefs === w.id) box.open = true;
}

async function refsSubmit(ev) {
  const form = ev.target.closest(".refs-form");
  if (!form) return;
  ev.preventDefault();
  const card = form.closest(".watch");
  const id = Number(card.dataset.id);
  const err = $(".refs-error", card);
  err.hidden = true;
  const btn = $("button", form);
  btn.disabled = true;
  try {
    await api(`/api/watches/${id}/refs`, {
      method: "POST",
      auth: true,
      body: { price: Number(form.elements.price.value), note: form.elements.note.value, seenOn: form.elements.seenOn.value },
    });
    state.openRefs = id;
    await loadWatches();
  } catch (e) {
    err.textContent = e.message;
    err.hidden = false;
    btn.disabled = false;
  }
}

async function refsDelete(btn) {
  const card = btn.closest(".watch");
  const id = Number(card.dataset.id);
  btn.disabled = true;
  try {
    await api(`/api/watches/${id}/refs/${btn.dataset.refId}`, { method: "DELETE", auth: true });
    state.openRefs = id;
    await loadWatches();
  } catch (e) {
    alert(`No se pudo quitar: ${e.message}`);
    btn.disabled = false;
  }
}

function resultRow(r) {
  const node = $("#result-row").content.cloneNode(true);
  $(".r-price", node).textContent = `${r.price} €`;
  $(".r-route", node).textContent = `${routeText(r.origin, r.destination)} · ${r.airline || "—"} · ${stopsText(Math.max(r.transfers, r.returnTransfers))}`;
  $(".r-dates", node).textContent = `${fmtDate(r.departAt)} → ${fmtDate(r.returnAt)}`;
  const buy = $(".r-buy", node);
  if (safeHref(r.link)) buy.href = r.link;
  else buy.remove();
  $(".r-gf", node).href = googleFlights(r.origin, r.destination, r.departAt, r.returnAt);
  return node;
}

async function loadSparkline(card, id) {
  try {
    const { history } = await api(`/api/watches/${id}/history`, { auth: true });
    if (history.length < 2) return;
    const prices = history.map((h) => h.min_price);
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    const span = max - min || 1;
    const pts = prices.map((p, i) => `${((i / (prices.length - 1)) * 116 + 2).toFixed(1)},${(32 - ((p - min) / span) * 28).toFixed(1)}`);
    const svg = $(".spark", card);
    $("polyline", svg).setAttribute("points", pts.join(" "));
    svg.removeAttribute("hidden"); // en SVG la propiedad .hidden no existe
    const cap = $(".spark-caption", card);
    cap.hidden = false;
    cap.textContent = `Evolución ${history.length} días · mínimo visto ${min} € · máximo ${max} €`;
  } catch {
    // La evolución es opcional.
  }
}

async function watchAction(ev) {
  const refBtn = ev.target.closest("button[data-ref-id]");
  if (refBtn) return refsDelete(refBtn);
  const btn = ev.target.closest("button[data-act]");
  if (!btn) return;
  const card = btn.closest(".watch");
  const id = Number(card.dataset.id);
  const w = state.watches.find((x) => x.id === id);
  const act = btn.dataset.act;

  if (act === "edit") return openForm(w);
  if (act === "delete" && !confirm(`¿Borrar la alerta «${w.name}»?`)) return;

  btn.disabled = true;
  const label = btn.textContent;
  if (act === "check") btn.textContent = "Comprobando…";
  try {
    if (act === "check") await api(`/api/watches/${id}/check`, { method: "POST", auth: true });
    if (act === "toggle") await api(`/api/watches/${id}/active`, { method: "POST", auth: true, body: { active: !w.active } });
    if (act === "delete") await api(`/api/watches/${id}`, { method: "DELETE", auth: true });
    await loadWatches();
  } catch (e) {
    alert(`No se pudo completar: ${e.message}`);
    btn.disabled = false;
    btn.textContent = label;
  }
}

async function testTelegram() {
  const btn = $("#tg-test");
  const out = $("#tg-out");
  btn.disabled = true;
  out.hidden = false;
  out.className = "notice";
  out.textContent = "Enviando mensaje de prueba…";
  try {
    await api("/api/telegram/test", { method: "POST", auth: true });
    out.classList.add("ok");
    out.textContent = "✅ Mensaje enviado. Revisa Telegram: si te ha llegado, las alertas también te llegarán.";
  } catch (e) {
    out.classList.add("bad");
    const tips = [
      [/chat not found/i, "El bot no puede escribirte: abre tu bot en Telegram y pulsa «Iniciar/Start», o revisa TELEGRAM_CHAT_ID."],
      [/Unauthorized|401/i, "El TELEGRAM_BOT_TOKEN es incorrecto: cópialo de nuevo de @BotFather (formato 123456:ABC…)."],
      [/blocked/i, "Has bloqueado al bot: desbloquéalo desde su chat."],
      [/faltan los secretos/i, "Añade los secretos en Cloudflare → Settings → Variables and Secrets (tipo Secret)."],
    ];
    const tip = tips.find(([re]) => re.test(e.message));
    out.textContent = `❌ ${e.message}${tip ? `\n${tip[1]}` : ""}`;
  } finally {
    btn.disabled = false;
  }
}

// ───────────────────────── buscador de ciudades ─────────────────────────

function placeLabel(p) {
  if (p.type === "city") return { main: p.name, sub: `${p.country} · todos sus aeropuertos` };
  return { main: p.name, sub: [p.city && p.city !== p.name ? p.city : "", p.country].filter(Boolean).join(", ") };
}

/** Nombre corto de la ciudad ("Buenos Aires" en vez de "Buenos Aires (todos los aeropuertos)"). */
const shortName = (p) => (p.city ?? p.name).replace(/\s*\(todos los aeropuertos\)\s*/i, "").trim();

/** Buscador con autocompletado; `onChoose(place)` recibe el lugar elegido. */
function attachPlaceSearch(box, onChoose) {
  const q = $(".place-q", box);
  const list = $(".place-results", box);
  let timer = 0;
  let seq = 0;

  const close = () => {
    list.hidden = true;
    list.replaceChildren();
  };

  const choose = (p) => {
    state.names[p.code] = shortName(p);
    onChoose(p);
    q.value = "";
    close();
    q.focus();
  };

  q.addEventListener("input", () => {
    clearTimeout(timer);
    const term = q.value.trim();
    if (term.length < 2) return close();
    timer = setTimeout(async () => {
      const mine = ++seq;
      try {
        const { places } = await api(`/api/places?q=${encodeURIComponent(term)}`);
        if (mine !== seq) return; // llegó una búsqueda más reciente
        list.replaceChildren();
        if (!places.length) {
          const li = document.createElement("li");
          li.className = "place-none";
          li.textContent = "Sin resultados. Prueba con otro nombre o en inglés.";
          list.append(li);
        }
        for (const p of places) {
          const li = document.createElement("li");
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "place-opt";
          const code = document.createElement("span");
          code.className = "place-code";
          code.textContent = p.code;
          const txt = document.createElement("span");
          const { main, sub } = placeLabel(p);
          const b = document.createElement("strong");
          b.textContent = main;
          const small = document.createElement("small");
          small.textContent = sub;
          txt.append(b, small);
          btn.append(code, txt);
          btn.addEventListener("click", () => choose(p));
          li.append(btn);
          list.append(li);
        }
        list.hidden = false;
      } catch {
        close();
      }
    }, 220);
  });

  q.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault(); // no enviar el formulario
      const first = $(".place-opt", list);
      if (first) first.click();
    } else if (ev.key === "Escape") {
      close();
    } else if (ev.key === "ArrowDown") {
      const first = $(".place-opt", list);
      if (first) {
        ev.preventDefault();
        first.focus();
      }
    }
  });

  list.addEventListener("keydown", (ev) => {
    const opts = [...list.querySelectorAll(".place-opt")];
    const i = opts.indexOf(document.activeElement);
    if (ev.key === "ArrowDown" && i < opts.length - 1) {
      ev.preventDefault();
      opts[i + 1].focus();
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      (i > 0 ? opts[i - 1] : q).focus();
    } else if (ev.key === "Escape") {
      close();
      q.focus();
    }
  });

  document.addEventListener("click", (ev) => {
    if (!box.contains(ev.target)) close();
  });
}

// ───────────────────────── formulario ─────────────────────────

const MAX_DESTS = 4;

function renderDestChips() {
  const wrap = $("#dest-chips");
  wrap.replaceChildren();
  for (const code of state.dests) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tag";
    b.dataset.code = code;
    b.setAttribute("aria-label", `Quitar ${city(code)}`);
    const name = document.createElement("span");
    name.textContent = city(code);
    const x = document.createElement("span");
    x.className = "tag-x";
    x.setAttribute("aria-hidden", "true");
    x.textContent = "×";
    b.append(name, x);
    wrap.append(b);
  }
  wrap.hidden = state.dests.length === 0;
  $("#dest-search").hidden = state.dests.length >= MAX_DESTS;
}

function addDest(p) {
  if (!state.dests.includes(p.code) && state.dests.length < MAX_DESTS) state.dests.push(p.code);
  renderDestChips();
}

function originChip(code, checked) {
  const label = document.createElement("label");
  label.className = "chip";
  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.name = "origin";
  cb.value = code;
  cb.checked = checked;
  const span = document.createElement("span");
  span.textContent = city(code);
  label.title = code;
  label.append(cb, span);
  return label;
}

function setOrigins(selected) {
  const chips = $("#origin-chips");
  chips.replaceChildren();
  const codes = [...new Set([...state.origins, ...selected])];
  for (const c of codes) chips.append(originChip(c, selected.includes(c)));
}

function addOrigin(p) {
  const existing = $(`input[name="origin"][value="${p.code}"]`);
  if (existing) existing.checked = true;
  else $("#origin-chips").append(originChip(p.code, true));
}

function isoToday(offset = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
}

function endOfMonthsAhead(n) {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 0)).toISOString().slice(0, 10);
}

/** Pasa una alerta antigua (fechas fijas o flexibles) al formato «disponible del X al Y». */
function asRange(w) {
  if (w.dateMode === "range") return w;
  if (w.dateMode === "flexible")
    return { ...w, departDate: isoToday(1), returnDate: endOfMonthsAhead(w.horizonMonths) };
  const base = Math.round((Date.parse(w.returnDate) - Date.parse(w.departDate)) / 86400000);
  const tol = w.departFlex + w.returnFlex;
  return {
    ...w,
    departDate: shiftDay(w.departDate, -w.departFlex),
    returnDate: shiftDay(w.returnDate, w.returnFlex),
    nightsMin: Math.max(0, base - tol),
    nightsMax: base + tol,
  };
}

function openForm(w = null) {
  const form = $("#watch-form");
  form.reset();
  state.editingId = w ? w.id : null;
  $("#form-title").textContent = w ? "Editar alerta" : "Nueva alerta";
  $("#save-form").textContent = w ? "Guardar cambios" : "Guardar y buscar";
  $("#form-error").hidden = true;

  const p = w ? asRange(w) : {};
  state.dests = [...(p.destinations ?? [])];
  renderDestChips();
  setOrigins(p.origins ?? state.origins.slice(0, 2));
  form.elements.name.value = w && w.name !== codeName(w.origins, w.destinations) ? w.name : "";
  form.elements.fromDate.value = p.departDate || isoToday(14);
  form.elements.toDate.value = p.returnDate || endOfMonthsAhead(3);
  form.elements.fromDate.min = form.elements.toDate.min = isoToday();
  form.elements.nightsMin.value = String(p.nightsMin ?? 3);
  form.elements.nightsMax.value = String(p.nightsMax ?? 7);
  form.elements.maxPrice.value = p.maxPrice ?? "";
  form.elements.maxStops.value = String(p.maxStops ?? 0);

  form.hidden = false;
  $("#new-watch").hidden = true;
  form.scrollIntoView({ behavior: "smooth", block: "start" });
  if (!w) $("#dest-search .place-q").focus({ preventScroll: true });
}

function closeForm() {
  $("#watch-form").hidden = true;
  $("#new-watch").hidden = false;
  state.editingId = null;
}

async function submitForm(ev) {
  ev.preventDefault();
  const f = ev.target.elements;
  const origins = [...ev.target.querySelectorAll('input[name="origin"]:checked')].map((c) => c.value);
  const showError = (msg) => {
    $("#form-error").textContent = msg;
    $("#form-error").hidden = false;
  };
  if (!state.dests.length) return showError("Elige al menos un destino.");
  if (!origins.length) return showError("Elige al menos un aeropuerto de salida.");

  const maxStops = Number(f.maxStops.value);
  const editing = state.watches.find((x) => x.id === state.editingId);
  const body = {
    kind: maxStops === 0 ? "europe" : "longhaul",
    dateMode: "range",
    name: f.name.value.trim() || `${cityList(origins)} → ${cityList(state.dests)}`,
    origins,
    destinations: state.dests,
    departDate: f.fromDate.value,
    returnDate: f.toDate.value,
    nightsMin: f.nightsMin.value,
    nightsMax: f.nightsMax.value,
    maxPrice: f.maxPrice.value === "" ? null : Number(f.maxPrice.value),
    maxStops,
    refDiscount: editing?.refDiscount ?? 15,
  };

  const btn = $("#save-form");
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Buscando vuelos…";
  $("#form-error").hidden = true;
  try {
    const path = state.editingId ? `/api/watches/${state.editingId}` : "/api/watches";
    await api(path, { method: state.editingId ? "PUT" : "POST", auth: true, body });
    closeForm();
    await loadWatches();
  } catch (e) {
    showError(e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

// ───────────────────────── arranque ─────────────────────────

async function init() {
  try {
    const cfg = await api("/api/config");
    state.origins = cfg.origins;
  } catch {
    // Sin configuración: se pueden añadir aeropuertos con el buscador.
  }
  attachPlaceSearch($("#dest-search"), addDest);
  attachPlaceSearch($("#origin-search"), addOrigin);
  $("#dest-chips").addEventListener("click", (ev) => {
    const tag = ev.target.closest(".tag");
    if (!tag) return;
    state.dests = state.dests.filter((c) => c !== tag.dataset.code);
    renderDestChips();
  });

  $("#new-watch").addEventListener("click", () => openForm());
  $("#tg-test").addEventListener("click", testTelegram);
  $("#cancel-form").addEventListener("click", closeForm);
  $("#watch-form").addEventListener("submit", submitForm);
  $("#watch-list").addEventListener("submit", refsSubmit);
  $("#watch-list").addEventListener("click", watchAction);
  $("#login-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    login($("#login-token").value.trim());
  });
  $("#logout").addEventListener("click", () => {
    store("del");
    state.token = "";
    setLoggedIn(false);
  });

  const saved = store("get");
  if (!(saved && (await login(saved)))) setLoggedIn(false);
}

init();
