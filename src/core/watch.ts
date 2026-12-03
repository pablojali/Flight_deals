import type { Offer } from "../types";
import type { SearchQuery } from "../sources/types";
import { median } from "./baseline";
import { localDate, tripKey } from "./trip";

export type WatchKind = "europe" | "longhaul";
/**
 * range = "estoy disponible del X al Y, viaje de N a M noches" (el modo de la interfaz);
 * fixed = fechas concretas ± días; flexible = cualquier fecha en los próximos N meses
 * (los dos últimos se mantienen para alertas antiguas).
 */
export type DateMode = "range" | "fixed" | "flexible";

/** Lo que el usuario define en el formulario. */
export interface WatchInput {
  name: string;
  kind: WatchKind;
  dateMode: DateMode;
  origins: string[];
  /** Vacío = cualquier destino (sólo Europa). */
  destinations: string[];
  // Modo fijo: ida/vuelta. Modo range: primer y último día disponible.
  departDate: string; // YYYY-MM-DD ("" en modo flexible)
  departFlex: number; // ± días
  returnDate: string;
  returnFlex: number;
  // Modo flexible (y noches también en modo range)
  horizonMonths: number;
  nightsMin: number;
  nightsMax: number;
  // Criterios de aviso
  maxPrice: number | null;
  maxStops: number;
  /** % por debajo de la mediana de tus precios de referencia para avisar. */
  refDiscount: number;
}

export interface WatchMatch {
  key: string;
  origin: string;
  destination: string;
  price: number;
  currency: string;
  airline: string;
  departAt: string;
  returnAt: string;
  transfers: number;
  returnTransfers: number;
  durationMin: number | null;
  link: string;
}

export type AlertReason = "under_max" | "below_ref" | "new_low";

export const WATCH_LIMITS = {
  maxOrigins: 6,
  maxDestinations: 4,
  maxFlexDays: 7,
  maxHorizonMonths: 12,
  maxNights: 60,
  /** Consultas a la API por comprobación de una alerta. */
  maxQueries: 24,
  /** Re-avisar del mismo viaje sólo si baja al menos este porcentaje. */
  realertDrop: 0.05,
  maxAlertsPerCheck: 3,
  keepResults: 8,
};

const IATA = /^[A-Z]{3}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

function isValidDate(s: unknown): s is string {
  return typeof s === "string" && DATE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && addDays(s, 0) === s;
}

function iataList(raw: unknown): string[] | null {
  const arr = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\s,;]+/) : null;
  if (!arr) return null;
  const out = [...new Set(arr.map((x) => String(x).trim().toUpperCase()).filter(Boolean))];
  return out.every((x) => IATA.test(x)) ? out : null;
}

function intIn(raw: unknown, min: number, max: number, fallback: number): number | null {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

/** Meses (YYYY-MM) que cubre la ventana fecha ± flex. */
export function monthsInWindow(date: string, flex: number): string[] {
  return [...new Set([addDays(date, -flex).slice(0, 7), addDays(date, flex).slice(0, 7)])];
}

/** Meses consecutivos desde el de `today`, `count` en total. */
export function monthsAhead(today: string, count: number): string[] {
  const [y, m] = today.split("-").map(Number) as [number, number];
  return Array.from({ length: count }, (_, i) => new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 7));
}

/** Último día (YYYY-MM-DD) que vigila una alerta flexible. */
function flexibleEnd(w: WatchInput, today: string): string {
  const last = monthsAhead(today, w.horizonMonths).at(-1)!;
  const [y, m] = last.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** Meses (YYYY-MM) entre dos fechas, ambos incluidos. */
export function monthsBetween(from: string, to: string): string[] {
  if (to < from) return [];
  const [y, m] = from.split("-").map(Number) as [number, number];
  const out: string[] = [];
  for (let i = 0; ; i++) {
    const month = new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 7);
    if (month > to.slice(0, 7)) return out;
    out.push(month);
  }
}

/** Primer y último día de salida posibles en modo range (desde mañana como pronto). */
export function rangeDepartures(w: WatchInput, today: string): { first: string; last: string } {
  const tomorrow = addDays(today, 1);
  return {
    first: w.departDate > tomorrow ? w.departDate : tomorrow,
    last: addDays(w.returnDate, -w.nightsMin),
  };
}

function rangeMonths(w: WatchInput, today: string): string[] {
  const { first, last } = rangeDepartures(w, today);
  return monthsBetween(first, last);
}

/** Nombre automático: "Marsella, Montpellier → Buenos Aires" (o con códigos si no hay nombres). */
export function autoWatchName(origins: string[], destinations: string[], nameOf: (code: string) => string = (c) => c): string {
  const list = (codes: string[]) => [...new Set(codes.map(nameOf))].join(", ");
  return `${list(origins)} → ${destinations.length ? list(destinations) : "cualquier destino"}`;
}

/** Consultas a la fuente necesarias para comprobar la alerta. */
export function planQueries(w: WatchInput, today: string): SearchQuery[] {
  const dests = w.destinations.length ? w.destinations : [undefined];
  const directOnly = w.maxStops === 0;
  const out: SearchQuery[] = [];
  for (const origin of w.origins)
    for (const destination of dests) {
      if (w.dateMode === "range") {
        for (const departure of rangeMonths(w, today)) out.push({ origin, destination, departure, directOnly });
      } else if (w.dateMode === "flexible") {
        for (const departure of monthsAhead(today, w.horizonMonths)) out.push({ origin, destination, departure, directOnly });
      } else {
        for (const departure of monthsInWindow(w.departDate, w.departFlex))
          for (const ret of monthsInWindow(w.returnDate, w.returnFlex))
            out.push({ origin, destination, departure, return: ret, directOnly });
      }
    }
  return out;
}

export type Validation = { ok: true; value: WatchInput } | { ok: false; error: string };

export function validateWatch(raw: unknown, today: string): Validation {
  if (!raw || typeof raw !== "object") return { ok: false, error: "datos inválidos" };
  const r = raw as Record<string, unknown>;

  const kind: WatchKind = r.kind === "longhaul" ? "longhaul" : "europe";
  const dateMode: DateMode = r.dateMode === "flexible" ? "flexible" : r.dateMode === "range" ? "range" : "fixed";
  const origins = iataList(r.origins);
  if (!origins || origins.length === 0) return { ok: false, error: "elige al menos un aeropuerto de salida (códigos IATA de 3 letras)" };
  if (origins.length > WATCH_LIMITS.maxOrigins) return { ok: false, error: `máximo ${WATCH_LIMITS.maxOrigins} aeropuertos de salida` };

  const destinations = iataList(r.destinations ?? "");
  if (!destinations) return { ok: false, error: "destino inválido: usa códigos IATA de 3 letras (p. ej. LIS, BUE)" };
  if (destinations.length > WATCH_LIMITS.maxDestinations) return { ok: false, error: `máximo ${WATCH_LIMITS.maxDestinations} destinos` };
  if (kind === "longhaul" && destinations.length === 0) return { ok: false, error: "en larga distancia indica el destino (p. ej. BUE para Buenos Aires)" };

  let departDate = "";
  let returnDate = "";
  let departFlex = 0;
  let returnFlex = 0;
  let horizonMonths = 6;
  let nightsMin = 0;
  let nightsMax = 0;

  if (dateMode === "range") {
    if (!isValidDate(r.departDate) || !isValidDate(r.returnDate)) return { ok: false, error: "indica entre qué fechas puedes viajar" };
    if (r.returnDate <= r.departDate) return { ok: false, error: "la fecha final debe ser posterior a la inicial" };
    const nmin = intIn(r.nightsMin, 0, WATCH_LIMITS.maxNights, kind === "longhaul" ? 10 : 2);
    const nmax = intIn(r.nightsMax, 0, WATCH_LIMITS.maxNights, kind === "longhaul" ? 30 : 7);
    if (nmin === null || nmax === null || nmin > nmax) return { ok: false, error: `duración del viaje inválida (0–${WATCH_LIMITS.maxNights} noches, mínimo ≤ máximo)` };
    departDate = r.departDate;
    returnDate = r.returnDate;
    nightsMin = nmin;
    nightsMax = nmax;
    const { first, last } = rangeDepartures({ departDate, returnDate, nightsMin } as WatchInput, today);
    if (last < first) return { ok: false, error: `no caben ${nightsMin} noches entre esas fechas (o ya han pasado)` };
    if (monthsBetween(first, last).length > WATCH_LIMITS.maxHorizonMonths)
      return { ok: false, error: `el periodo no puede abarcar más de ${WATCH_LIMITS.maxHorizonMonths} meses` };
  } else if (dateMode === "fixed") {
    if (!isValidDate(r.departDate) || !isValidDate(r.returnDate)) return { ok: false, error: "fechas inválidas" };
    const df = intIn(r.departFlex, 0, WATCH_LIMITS.maxFlexDays, 0);
    const rf = intIn(r.returnFlex, 0, WATCH_LIMITS.maxFlexDays, 0);
    if (df === null || rf === null) return { ok: false, error: `el margen debe estar entre 0 y ${WATCH_LIMITS.maxFlexDays} días` };
    if (r.returnDate < r.departDate) return { ok: false, error: "la vuelta no puede ser antes de la ida" };
    if (addDays(r.departDate, df) < today) return { ok: false, error: "las fechas de ida ya han pasado" };
    departDate = r.departDate;
    returnDate = r.returnDate;
    departFlex = df;
    returnFlex = rf;
    nightsMin = nightsMax = daysBetween(departDate, returnDate);
  } else {
    const h = intIn(r.horizonMonths, 1, WATCH_LIMITS.maxHorizonMonths, 6);
    const nmin = intIn(r.nightsMin, 0, WATCH_LIMITS.maxNights, kind === "longhaul" ? 10 : 2);
    const nmax = intIn(r.nightsMax, 0, WATCH_LIMITS.maxNights, kind === "longhaul" ? 30 : 7);
    if (h === null) return { ok: false, error: `vigilar entre 1 y ${WATCH_LIMITS.maxHorizonMonths} meses` };
    if (nmin === null || nmax === null || nmin > nmax) return { ok: false, error: `duración del viaje inválida (0–${WATCH_LIMITS.maxNights} noches, mínimo ≤ máximo)` };
    horizonMonths = h;
    nightsMin = nmin;
    nightsMax = nmax;
  }

  let maxPrice: number | null = null;
  if (r.maxPrice !== undefined && r.maxPrice !== null && r.maxPrice !== "") {
    const n = Number(r.maxPrice);
    if (!Number.isFinite(n) || n < 1 || n > 20000) return { ok: false, error: "precio máximo inválido" };
    maxPrice = Math.round(n);
  }

  const maxStops = kind === "europe" ? 0 : intIn(r.maxStops, 0, 2, 1);
  if (maxStops === null) return { ok: false, error: "escalas máximas: 0, 1 o 2" };
  const refDiscount = intIn(r.refDiscount, 5, 60, 15);
  if (refDiscount === null) return { ok: false, error: "el % bajo tu referencia debe estar entre 5 y 60" };

  const autoName = autoWatchName(origins, destinations);
  const name = typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 60) : autoName;

  const value: WatchInput = {
    name,
    kind,
    dateMode,
    origins,
    destinations,
    departDate,
    departFlex,
    returnDate,
    returnFlex,
    horizonMonths,
    nightsMin,
    nightsMax,
    maxPrice,
    maxStops,
    refDiscount,
  };
  const queries = planQueries(value, today).length;
  if (queries > WATCH_LIMITS.maxQueries) {
    const hint = dateMode === "fixed" ? "reduce aeropuertos o destinos" : "reduce aeropuertos, destinos o el periodo";
    return { ok: false, error: `demasiadas combinaciones (${queries} búsquedas, máximo ${WATCH_LIMITS.maxQueries}): ${hint}` };
  }
  return { ok: true, value };
}

/** ¿El viaje cae en las fechas de la alerta y respeta las escalas? */
export function matchesWatch(o: Offer, w: WatchInput, today: string): boolean {
  if (o.transfers > w.maxStops || o.returnTransfers > w.maxStops) return false;
  const dep = localDate(o.departAt);
  const ret = localDate(o.returnAt);
  if (w.dateMode === "range") {
    const nights = daysBetween(dep, ret);
    return dep > today && dep >= w.departDate && ret <= w.returnDate && nights >= w.nightsMin && nights <= w.nightsMax;
  }
  if (w.dateMode === "flexible") {
    const nights = daysBetween(dep, ret);
    return dep > today && dep <= flexibleEnd(w, today) && nights >= w.nightsMin && nights <= w.nightsMax;
  }
  return (
    dep >= addDays(w.departDate, -w.departFlex) &&
    dep <= addDays(w.departDate, w.departFlex) &&
    ret >= addDays(w.returnDate, -w.returnFlex) &&
    ret <= addDays(w.returnDate, w.returnFlex)
  );
}

/** Filtra, deduplica y ordena por precio las ofertas que encajan con la alerta. */
export function collectMatches(offers: Offer[], w: WatchInput, today: string): WatchMatch[] {
  const byKey = new Map<string, WatchMatch>();
  for (const o of offers) {
    if (!matchesWatch(o, w, today)) continue;
    const key = tripKey(o);
    const prev = byKey.get(key);
    if (prev && prev.price <= o.price) continue;
    byKey.set(key, {
      key,
      origin: o.origin,
      destination: o.destination,
      price: o.price,
      currency: o.currency,
      airline: o.airline,
      departAt: o.departAt,
      returnAt: o.returnAt,
      transfers: o.transfers,
      returnTransfers: o.returnTransfers,
      durationMin: o.durationTotalMin ?? null,
      link: o.link,
    });
  }
  return [...byKey.values()].sort((a, b) => a.price - b.price);
}

/** Mediana de tus precios de referencia (null si no hay). */
export function referenceMedian(prices: number[]): number | null {
  const clean = prices.filter((p) => Number.isFinite(p) && p > 0);
  return clean.length ? median(clean) : null;
}

/** Precio por debajo del cual se avisa según tus referencias. */
export function referenceThreshold(refMedian: number | null, w: WatchInput): number | null {
  return refMedian === null ? null : Math.round(refMedian * (1 - w.refDiscount / 100));
}

/**
 * Qué avisar:
 *  - con precio máximo y/o precios de referencia: los viajes por debajo de cualquiera de
 *    los dos umbrales que no se hayan avisado (o que hayan bajado un 5 % desde el último aviso);
 *  - sin ninguno de los dos: el más barato, si es un nuevo mínimo (−5 %) respecto a lo ya avisado.
 */
export function pickAlerts(
  matches: WatchMatch[],
  w: WatchInput,
  alerted: Map<string, number>,
  refMedian: number | null = null,
): Array<{ match: WatchMatch; reason: AlertReason }> {
  const drop = 1 - WATCH_LIMITS.realertDrop;
  const refT = referenceThreshold(refMedian, w);
  if (w.maxPrice !== null || refT !== null) {
    const limit = Math.max(w.maxPrice ?? -Infinity, refT ?? -Infinity);
    return matches
      .filter((m) => m.price <= limit)
      .filter((m) => {
        const prev = alerted.get(m.key);
        return prev === undefined || m.price <= prev * drop;
      })
      .slice(0, WATCH_LIMITS.maxAlertsPerCheck)
      .map((match) => ({
        match,
        reason: w.maxPrice !== null && match.price <= w.maxPrice ? ("under_max" as const) : ("below_ref" as const),
      }));
  }
  const cheapest = matches[0];
  if (!cheapest) return [];
  const bestAlerted = alerted.size ? Math.min(...alerted.values()) : Infinity;
  return cheapest.price <= bestAlerted * drop ? [{ match: cheapest, reason: "new_low" }] : [];
}

/**
 * Caduca cuando ya no es posible salir: fechas fijas al pasar la ventana de ida,
 * periodo disponible cuando no caben las noches mínimas; las flexibles no caducan.
 */
export function isExpired(w: WatchInput, today: string): boolean {
  if (w.dateMode === "flexible") return false;
  if (w.dateMode === "range") {
    const { first, last } = rangeDepartures(w, today);
    return last < first;
  }
  return addDays(w.departDate, w.departFlex) < today;
}

export interface CalendarDay {
  date: string; // salida (fecha local)
  price: number;
  nights: number;
  returnAt: string;
  airline: string;
  stops: number;
  origin: string;
  destination: string;
}

export interface PriceCalendar {
  months: string[];
  nightsMin: number;
  nightsMax: number;
  days: CalendarDay[];
}

/**
 * Calendario de precios: el viaje más barato por día de salida.
 *  - fechas fijas: meses de la ventana de ida, estancias de duración parecida a la buscada
 *    (± el margen total de la alerta, mínimo ±2 noches);
 *  - flexible: todos los meses vigilados, estancias dentro del rango de noches.
 * Usa las ofertas ya descargadas, así que no consume consultas extra.
 */
export function buildCalendar(offers: Offer[], w: WatchInput, today: string): PriceCalendar {
  let months: string[];
  let nightsMin: number;
  let nightsMax: number;
  if (w.dateMode === "range") {
    months = rangeMonths(w, today);
    nightsMin = w.nightsMin;
    nightsMax = w.nightsMax;
  } else if (w.dateMode === "flexible") {
    months = monthsAhead(today, w.horizonMonths);
    nightsMin = w.nightsMin;
    nightsMax = w.nightsMax;
  } else {
    months = monthsInWindow(w.departDate, w.departFlex);
    const target = daysBetween(w.departDate, w.returnDate);
    const tol = Math.max(2, w.departFlex + w.returnFlex);
    nightsMin = Math.max(0, target - tol);
    nightsMax = target + tol;
  }

  const best = new Map<string, CalendarDay>();
  for (const o of offers) {
    const date = localDate(o.departAt);
    if (!months.includes(date.slice(0, 7))) continue;
    if (o.transfers > w.maxStops || o.returnTransfers > w.maxStops) continue;
    const nights = daysBetween(date, localDate(o.returnAt));
    if (w.dateMode === "range" && (date < w.departDate || localDate(o.returnAt) > w.returnDate)) continue;
    if (nights < nightsMin || nights > nightsMax) continue;
    const prev = best.get(date);
    if (prev && prev.price <= o.price) continue;
    best.set(date, {
      date,
      price: o.price,
      nights,
      returnAt: o.returnAt,
      airline: o.airline,
      stops: Math.max(o.transfers, o.returnTransfers),
      origin: o.origin,
      destination: o.destination,
    });
  }
  const days = [...best.values()].sort((a, b) => a.date.localeCompare(b.date));
  return { months, nightsMin, nightsMax, days };
}

export interface RefInput {
  price: number;
  seenOn: string;
  note: string;
}

export function validateRef(raw: unknown, today: string): { ok: true; value: RefInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") return { ok: false, error: "datos inválidos" };
  const r = raw as Record<string, unknown>;
  const price = Number(r.price);
  if (!Number.isFinite(price) || price < 1 || price > 20000) return { ok: false, error: "precio inválido" };
  const seenOn = r.seenOn === undefined || r.seenOn === "" ? today : r.seenOn;
  if (!isValidDate(seenOn) || seenOn > today) return { ok: false, error: "fecha inválida (no puede ser futura)" };
  const note = typeof r.note === "string" ? r.note.trim().slice(0, 60) : "";
  return { ok: true, value: { price: Math.round(price), seenOn, note } };
}
