import { MODES } from "../config";
import { googleFlightsLink } from "../core/links";
import { localDate, localTime } from "../core/trip";
import type { DealRow } from "../storage/db";
import type { TripMode } from "../types";

const WEEKDAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];

function prettyDate(iso: string): string {
  const d = localDate(iso);
  const wd = WEEKDAYS[new Date(`${d}T12:00:00Z`).getUTCDay()];
  return `${wd} ${d.slice(8, 10)}/${d.slice(5, 7)}`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function formatDealMessage(d: DealRow): string {
  const mode = MODES[d.mode as TripMode]?.label ?? d.mode;
  const pct = Math.round(d.discount * 100);
  const head = d.error_fare ? "🚨 <b>¿TARIFA ERRÓNEA?</b>" : "✈️ <b>Oferta detectada</b>";
  const lines = [
    `${head} · ${escapeHtml(mode)}`,
    "",
    `<b>${d.origin} → ${d.destination}</b>  ${escapeHtml(d.airline)}`,
    `🛫 ${prettyDate(d.depart_at)} ${localTime(d.depart_at)}`,
    `🛬 vuelta ${prettyDate(d.return_at)} ${localTime(d.return_at)}`,
    d.useful_hours !== null ? `⏱️ ~${Math.round(d.useful_hours)} h útiles en destino` : "",
    `💶 <b>${d.price} ${d.currency}</b> ida y vuelta (normal ~${Math.round(d.median_price)} ${d.currency}, −${pct}%)`,
  ].filter((l) => l !== "");

  const gf = googleFlightsLink(d.origin, d.destination, d.depart_at, d.return_at);
  const links = [d.link ? `<a href="${escapeHtml(d.link)}">Ver oferta</a>` : "", `<a href="${escapeHtml(gf)}">Google Flights</a>`];
  return [...lines, "", links.filter(Boolean).join(" · ")].join("\n");
}

export async function sendTelegram(
  token: string,
  chatId: string,
  html: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const res = await fetchFn(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: html, parse_mode: "HTML", disable_web_page_preview: true }),
  });
  if (!res.ok) {
    // Telegram explica el motivo en `description` (p. ej. "Bad Request: chat not found").
    // No incluimos el token en el mensaje de error.
    const body = (await res.json().catch(() => ({}))) as { description?: string };
    throw new Error(`Telegram HTTP ${res.status}${body.description ? `: ${body.description}` : ""}`);
  }
}

export function formatWatchMessage(
  watchName: string,
  m: { origin: string; destination: string; price: number; currency: string; airline: string; departAt: string; returnAt: string; transfers: number; returnTransfers: number; link: string },
  reason: "under_max" | "below_ref" | "new_low",
  info: { maxPrice: number | null; refMedian: number | null },
  names: Record<string, string> = {},
): string {
  const name = escapeHtml(watchName);
  const city = (code: string) => escapeHtml(names[code] ?? code);
  const head =
    reason === "under_max"
      ? `🔔 <b>${name}</b>: por debajo de ${info.maxPrice} ${m.currency}`
      : reason === "below_ref"
        ? `💡 <b>${name}</b>: ${Math.round((1 - m.price / info.refMedian!) * 100)}% por debajo de tus referencias (~${Math.round(info.refMedian!)} ${m.currency})`
        : `📉 <b>${name}</b>: nuevo precio mínimo`;
  const stops = (n: number) => (n === 0 ? "directo" : `${n} escala${n > 1 ? "s" : ""}`);
  const gf = googleFlightsLink(m.origin, m.destination, m.departAt, m.returnAt);
  const links = [m.link ? `<a href="${escapeHtml(m.link)}">Ver oferta</a>` : "", `<a href="${escapeHtml(gf)}">Google Flights</a>`];
  return [
    head,
    "",
    `<b>${city(m.origin)} → ${city(m.destination)}</b>  ${escapeHtml(m.airline)}`,
    `🛫 ${prettyDate(m.departAt)} ${localTime(m.departAt)} (${stops(m.transfers)})`,
    `🛬 vuelta ${prettyDate(m.returnAt)} ${localTime(m.returnAt)} (${stops(m.returnTransfers)})`,
    `💶 <b>${m.price} ${m.currency}</b> ida y vuelta`,
    "",
    links.filter(Boolean).join(" · "),
  ].join("\n");
}
