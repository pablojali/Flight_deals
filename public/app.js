const $ = (sel, root = document) => root.querySelector(sel);
const WEEKDAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const AIRPORTS = {
  MPL: "Montpellier", MRS: "Marsella", FNI: "Nîmes", BZR: "Béziers", TLN: "Toulon", AVN: "Aviñón",
  CCF: "Carcassonne", PGF: "Perpiñán", NCE: "Niza", TLS: "Toulouse",
};
const DEST_HINTS = {
  europe: {
    placeholder: "LIS, OPO, RAK… (vacío = cualquier destino)",
    hint: "Códigos IATA separados por comas. Déjalo vacío para que te avise de cualquier destino barato.",
  },
  longhaul: {
    placeholder: "BUE",
    hint: "Argentina: BUE (todos los aeropuertos de Buenos Aires), COR Córdoba, MDZ Mendoza. Consejo: añade BCN, MAD o PAR como salida, desde allí hay muchos más vuelos.",
  },
};
const TOKEN_KEY = "fd-admin-token";

const state = { token: "", modes: {}, origins: [], watches: [], names: {}, deals: [], editingId: null, pendingPrefill: null };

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

function option(value, label) {
  const o = document.createElement("option");
  o.value = value;
  o.textContent = label;
  return o;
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

/** "MRS Marsella" si conocemos la ciudad; si no, solo el código. */
function named(code) {
  const n = state.names[code] ?? AIRPORTS[code];
  return n ? `${code} ${n}` : code;
}
const routeText = (o, d) => `${named(o)} → ${named(d)}`;

// ───────────────────────── pestañas ─────────────────────────

function showTab(name) {
  for (const t of ["watches", "radar"]) {
    const on = t === name;
    $(`#tab-${t}`).setAttribute("aria-selected", String(on));
    $(`#panel-${t}`).hidden = !on;
  }
  if (name === "radar") loadDeals();
}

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
    if (state.pendingPrefill) {
      openForm(null, state.pendingPrefill);
      state.pendingPrefill = null;
    }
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

  $(".watch-name", node).textContent = w.name;
  const autoName = `${w.origins.join(", ")} → ${w.destinations.length ? w.destinations.join(", ") : "cualquier destino"}`;
  $(".watch-route", node).textContent =
    `${w.origins.map(named).join(", ")} → ${w.destinations.length ? w.destinations.map(named).join(", ") : "cualquier destino"}`;
  $(".watch-route", node).hidden = autoName === w.name && w.origins.every((c) => !state.names[c]);
  $(".kind", node).textContent = w.kind === "longhaul" ? "Larga distancia" : "Europa";
  $(".paused", node).hidden = w.active;

  const flex = (n) => (n ? ` ±${n}` : "");
  const dates =
    w.dateMode === "flexible"
      ? [`cualquier fecha en los próximos ${w.horizonMonths} meses`, `${w.nightsMin}–${w.nightsMax} noches`]
      : [`ida ${fmtDay(w.departDate)}${flex(w.departFlex)}`, `vuelta ${fmtDay(w.returnDate)}${flex(w.returnFlex)}`];
  const when = [];
  if (w.maxPrice) when.push(`por debajo de ${w.maxPrice} €`);
  if (w.refThreshold) when.push(`por debajo de ${w.refThreshold} € (tus referencias −${w.refDiscount} %)`);
  const criteria = [
    ...dates,
    when.length ? `avisa ${when.join(" o ")}` : "avisa de nuevos mínimos",
    w.maxStops === 0 ? "solo directos" : `hasta ${stopsText(w.maxStops)}`,
  ];
  if (w.dateMode === "flexible") $(".kind", node).textContent += " · flexible";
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
      ? w.dateMode === "flexible"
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
  const fixed = w.dateMode !== "flexible";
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

// ───────────────────────── buscador de códigos IATA ─────────────────────────

function addCode(input, code) {
  const codes = input.value.split(/[\s,;]+/).map((c) => c.trim().toUpperCase()).filter(Boolean);
  if (!codes.includes(code)) codes.push(code);
  input.value = codes.join(", ");
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function placeLabel(p) {
  if (p.type === "city") return { main: p.name, sub: `${p.country} · todos sus aeropuertos` };
  return { main: p.name, sub: [p.city && p.city !== p.name ? p.city : "", p.country].filter(Boolean).join(", ") };
}

function attachPlaceSearch(box) {
  const q = $(".place-q", box);
  const list = $(".place-results", box);
  const target = document.getElementById(box.dataset.target);
  let timer = 0;
  let seq = 0;

  const close = () => {
    list.hidden = true;
    list.replaceChildren();
  };

  const choose = (code) => {
    addCode(target, code);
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
          btn.addEventListener("click", () => choose(p.code));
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

function setKind(kind) {
  const form = $("#watch-form");
  form.elements.kind.value = kind;
  $("#stops-field").hidden = kind !== "longhaul";
  $("#dest-input").placeholder = DEST_HINTS[kind].placeholder;
  $("#dest-hint").textContent = DEST_HINTS[kind].hint;
}

function setDateMode(mode) {
  const form = $("#watch-form");
  form.elements.dateMode.value = mode;
  $("#fixed-dates").hidden = mode !== "fixed";
  $("#flex-dates").hidden = mode !== "flexible";
  for (const name of ["departDate", "returnDate"]) form.elements[name].required = mode === "fixed";
}

function addDaysStr(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

/** `w` = alerta a editar; `prefill` = valores iniciales para una nueva (p. ej. desde el radar). */
function openForm(w = null, prefill = null) {
  const form = $("#watch-form");
  form.reset();
  state.editingId = w ? w.id : null;
  $("#form-title").textContent = w ? "Editar alerta" : "Nueva alerta";
  $("#save-form").textContent = w ? "Guardar cambios" : "Guardar y buscar";
  $("#form-error").hidden = true;

  const local = new Set(state.origins);
  const p = w ?? prefill ?? {};
  const origins = p.origins ?? [state.origins[0]].filter(Boolean);
  for (const cb of form.querySelectorAll('input[name="origin"]')) cb.checked = origins.includes(cb.value);
  form.elements.extraOrigins.value = origins.filter((o) => !local.has(o)).join(", ");
  form.elements.name.value = p.name ?? "";
  form.elements.destinations.value = (p.destinations ?? []).join(", ");
  form.elements.departDate.value = p.departDate || addDaysStr(30);
  form.elements.returnDate.value = p.returnDate || addDaysStr(33);
  form.elements.departFlex.value = String(p.departFlex ?? 2);
  form.elements.returnFlex.value = String(p.returnFlex ?? 2);
  form.elements.maxPrice.value = p.maxPrice ?? "";
  form.elements.maxStops.value = String(p.maxStops ?? 1);
  form.elements.refDiscount.value = String(p.refDiscount ?? 15);
  const kind = p.kind ?? "europe";
  form.elements.horizonMonths.value = String(p.horizonMonths ?? 6);
  form.elements.nightsMin.value = String(p.dateMode === "flexible" ? p.nightsMin : kind === "longhaul" ? 10 : 2);
  form.elements.nightsMax.value = String(p.dateMode === "flexible" ? p.nightsMax : kind === "longhaul" ? 30 : 7);
  setKind(kind);
  setDateMode(p.dateMode ?? "fixed");

  form.hidden = false;
  $("#new-watch").hidden = true;
  form.scrollIntoView({ behavior: "smooth", block: "start" });
}

function closeForm() {
  $("#watch-form").hidden = true;
  $("#new-watch").hidden = false;
  state.editingId = null;
}

async function submitForm(ev) {
  ev.preventDefault();
  const f = ev.target.elements;
  const checked = [...ev.target.querySelectorAll('input[name="origin"]:checked')].map((c) => c.value);
  const extra = f.extraOrigins.value.split(/[\s,;]+/).filter(Boolean);
  const body = {
    kind: f.kind.value,
    name: f.name.value,
    origins: [...checked, ...extra],
    destinations: f.destinations.value,
    departDate: f.departDate.value,
    departFlex: Number(f.departFlex.value),
    returnDate: f.returnDate.value,
    returnFlex: Number(f.returnFlex.value),
    maxPrice: f.maxPrice.value === "" ? null : Number(f.maxPrice.value),
    maxStops: Number(f.maxStops.value),
    dateMode: f.dateMode.value,
    horizonMonths: Number(f.horizonMonths.value),
    nightsMin: f.nightsMin.value,
    nightsMax: f.nightsMax.value,
    refDiscount: Number(f.refDiscount.value),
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
    $("#form-error").textContent = e.message;
    $("#form-error").hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

function buildForm() {
  const chips = $("#origin-chips");
  for (const o of state.origins) {
    const label = document.createElement("label");
    label.className = "chip";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.name = "origin";
    cb.value = o;
    const span = document.createElement("span");
    span.textContent = `${AIRPORTS[o] ?? o} · ${o}`;
    label.append(cb, span);
    chips.append(label);
  }
  const hz = $('select[name="horizonMonths"]');
  for (const n of [1, 2, 3, 4, 6, 9, 12]) hz.append(option(String(n), `${n} mes${n > 1 ? "es" : ""}`));
  for (const name of ["departFlex", "returnFlex"]) {
    const sel = $(`select[name="${name}"]`);
    for (let i = 0; i <= 7; i++) sel.append(option(String(i), i === 0 ? "fecha exacta" : `± ${i} día${i > 1 ? "s" : ""}`));
  }
}

// ───────────────────────── radar ─────────────────────────

function readFilters() {
  const params = new URLSearchParams();
  for (const [k, v] of new FormData($("#filters"))) if (v) params.set(k, String(v));
  return params;
}

function fillDestFilter() {
  const sel = $("#dest-filter");
  const current = sel.value;
  const dests = [...new Set(state.deals.map((d) => d.destination))].sort((a, b) =>
    (state.names[a] ?? a).localeCompare(state.names[b] ?? b, "es"),
  );
  sel.replaceChildren(option("", "Todos"), ...dests.map((d) => option(d, state.names[d] ? `${state.names[d]} (${d})` : d)));
  sel.value = dests.includes(current) ? current : "";
}

function watchDestination(d) {
  const nights = Math.max(0, Math.round((Date.parse(d.return_at.slice(0, 10)) - Date.parse(d.depart_at.slice(0, 10))) / 86400000));
  const prefill = {
    kind: "europe",
    dateMode: "flexible",
    name: `${state.names[d.destination] ?? d.destination} desde ${state.names[d.origin] ?? d.origin}`,
    origins: [d.origin],
    destinations: [d.destination],
    horizonMonths: 6,
    nightsMin: Math.max(0, nights - 1),
    nightsMax: nights + 2,
  };
  showTab("watches");
  if (state.token) openForm(null, prefill);
  else {
    state.pendingPrefill = prefill;
    $("#login-token").focus();
  }
}

function renderDeals(deals) {
  const dest = $("#dest-filter").value;
  if (dest) deals = deals.filter((d) => d.destination === dest);
  const grid = $("#deals");
  grid.replaceChildren();
  const status = $("#status");
  if (deals.length === 0) {
    status.textContent = "No hay ofertas con estos filtros ahora mismo. El radar se actualiza cada pocas horas.";
    return;
  }
  status.textContent = `${deals.length} ofertas, ordenadas por puntuación`;
  for (const d of deals) {
    const node = $("#card").content.cloneNode(true);
    if (d.error_fare) $(".card", node).classList.add("is-error");
    $(".route", node).textContent = routeText(d.origin, d.destination);
    $(".watch-dest", node).addEventListener("click", () => watchDestination(d));
    $(".mode", node).textContent = state.modes[d.mode] ?? d.mode;
    $(".error-fare", node).hidden = !d.error_fare;
    $(".out", node).textContent = fmtDate(d.depart_at);
    $(".back", node).textContent = fmtDate(d.return_at);
    $(".hours", node).textContent =
      `${d.airline || "—"}${d.useful_hours != null ? ` · ~${Math.round(d.useful_hours)} h útiles en destino` : ""}`;
    $(".price", node).textContent = `${d.price} €`;
    $(".normal", node).textContent = `normal ~${Math.round(d.median_price)} € · −${Math.round(d.discount * 100)}%`;
    const buy = $(".buy", node);
    if (safeHref(d.link)) buy.href = d.link;
    else buy.remove();
    $(".gf", node).href = d.google_flights;
    grid.append(node);
  }
}

async function loadDeals() {
  $("#status").textContent = "Cargando…";
  try {
    const { deals, names } = await api(`/api/deals?${readFilters()}`);
    state.deals = deals;
    Object.assign(state.names, names ?? {});
    fillDestFilter();
    renderDeals(deals);
  } catch (e) {
    $("#status").textContent = `No se pudieron cargar las ofertas (${e.message}).`;
  }
}

async function scanNow() {
  const out = $("#scan-out");
  out.hidden = false;
  if (!state.token) {
    out.textContent = "Entra primero con tu contraseña en «Mis alertas».";
    return;
  }
  const btn = $("#scan-btn");
  btn.disabled = true;
  out.textContent = "Escaneando… (puede tardar hasta un minuto)";
  try {
    const r = await api("/api/scan?origins=MPL,MRS", { method: "POST", auth: true });
    out.textContent = `Escaneo hecho: ${r.offers} viajes analizados, ${r.deals} ofertas, ${r.alerts} avisos enviados.${r.errors.length ? `\nErrores: ${r.errors.join("\n")}` : ""}`;
    await loadDeals();
  } catch (e) {
    out.textContent = `Error: ${e.message}`;
  } finally {
    btn.disabled = false;
  }
}

// ───────────────────────── arranque ─────────────────────────

async function init() {
  try {
    const cfg = await api("/api/config");
    state.modes = cfg.modes;
    state.origins = cfg.origins;
    for (const o of cfg.origins) $("#origin").append(option(o, `${AIRPORTS[o] ?? o} (${o})`));
    for (const [k, label] of Object.entries(cfg.modes)) $("#mode").append(option(k, label));
  } catch {
    // Filtros y aeropuertos quedan vacíos; el resto funciona.
  }
  buildForm();
  for (const box of document.querySelectorAll(".place-search")) attachPlaceSearch(box);

  $("#tab-watches").addEventListener("click", () => showTab("watches"));
  $("#tab-radar").addEventListener("click", () => showTab("radar"));
  $("#filters").addEventListener("change", loadDeals);
  $("#scan-btn").addEventListener("click", scanNow);
  $("#new-watch").addEventListener("click", () => openForm());
  $("#tg-test").addEventListener("click", testTelegram);
  $("#cancel-form").addEventListener("click", closeForm);
  $("#watch-form").addEventListener("submit", submitForm);
  for (const r of document.querySelectorAll('input[name="kind"]')) r.addEventListener("change", () => setKind(r.value));
  for (const r of document.querySelectorAll('input[name="dateMode"]')) r.addEventListener("change", () => setDateMode(r.value));
  $("#watch-list").addEventListener("submit", refsSubmit);
  $("#dest-filter").addEventListener("change", (ev) => {
    ev.stopPropagation(); // filtra en el navegador, sin volver a pedir datos
    renderDeals(state.deals);
  });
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
