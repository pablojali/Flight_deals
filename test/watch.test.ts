import { describe, expect, it } from "vitest";
import {
  collectMatches,
  isExpired,
  monthsInWindow,
  pickAlerts,
  planQueries,
  validateWatch,
  type WatchInput,
  type WatchMatch,
} from "../src/core/watch";
import { FixtureSource } from "../src/sources/fixture";
import { offer } from "./helpers";

const TODAY = "2026-11-25";

const europe: WatchInput = {
  name: "Lisboa puente",
  kind: "europe",
  dateMode: "fixed",
  horizonMonths: 6,
  nightsMin: 3,
  nightsMax: 3,
  refDiscount: 15,
  origins: ["MPL", "MRS"],
  destinations: ["LIS"],
  departDate: "2026-12-05",
  departFlex: 2,
  returnDate: "2026-12-08",
  returnFlex: 1,
  maxPrice: 120,
  maxStops: 0,
};

const argentina: WatchInput = {
  name: "Navidad en Argentina",
  kind: "longhaul",
  dateMode: "fixed",
  horizonMonths: 6,
  nightsMin: 21,
  nightsMax: 21,
  refDiscount: 15,
  origins: ["MRS", "BCN"],
  destinations: ["BUE"],
  departDate: "2026-12-20",
  departFlex: 3,
  returnDate: "2027-01-10",
  returnFlex: 3,
  maxPrice: null,
  maxStops: 1,
};

describe("validateWatch", () => {
  it("acepta una alerta de Europa y fuerza vuelos directos", () => {
    const v = validateWatch({ ...europe, maxStops: 2, origins: "mpl, mrs" }, TODAY);
    expect(v).toEqual({ ok: true, value: { ...europe, maxStops: 0 } });
  });

  it("larga distancia exige destino y permite escalas", () => {
    expect(validateWatch({ ...argentina, destinations: [] }, TODAY)).toMatchObject({ ok: false });
    const v = validateWatch(argentina, TODAY);
    expect(v.ok && v.value.maxStops).toBe(1);
  });

  it("genera un nombre si no se da", () => {
    const v = validateWatch({ ...europe, name: "", destinations: [] }, TODAY);
    expect(v.ok && v.value.name).toBe("MPL, MRS → cualquier destino");
  });

  it("rechaza datos incoherentes", () => {
    const bad = [
      { ...europe, origins: [] },
      { ...europe, origins: ["MONTPELLIER"] },
      { ...europe, returnDate: "2026-12-01" },
      { ...europe, departDate: "2026-02-30" },
      { ...europe, departDate: "2026-11-01", returnDate: "2026-11-05" },
      { ...europe, departFlex: 15 },
      { ...europe, maxPrice: -3 },
      // 6 orígenes × 3 destinos × 2 meses de ida = 36 búsquedas > 24
      { ...argentina, origins: ["MPL", "MRS", "FNI", "BCN", "MAD", "PAR"], destinations: ["BUE", "EZE", "SCL"], departDate: "2026-12-30" },
    ];
    for (const b of bad) expect(validateWatch(b, TODAY).ok, JSON.stringify(b)).toBe(false);
  });
});

describe("planQueries", () => {
  it("cubre los meses de la ventana y respeta directos", () => {
    expect(monthsInWindow("2026-12-30", 3)).toEqual(["2026-12", "2027-01"]);
    const q = planQueries(argentina, TODAY);
    expect(q).toHaveLength(2); // 2 orígenes × 1 destino × 1 mes ida × 1 mes vuelta
    expect(q[0]).toEqual({ origin: "MRS", destination: "BUE", departure: "2026-12", return: "2027-01", directOnly: false });
    expect(planQueries(europe, TODAY).every((x) => x.directOnly)).toBe(true);
  });
});

describe("collectMatches", () => {
  it("filtra por ventana de fechas y escalas, ordenado por precio", () => {
    const offers = [
      offer({ price: 90, departAt: "2026-12-04T07:00:00+01:00", returnAt: "2026-12-08T20:00:00+00:00" }),
      offer({ price: 70, departAt: "2026-12-07T07:00:00+01:00", returnAt: "2026-12-09T20:00:00+00:00" }),
      offer({ price: 50, departAt: "2026-12-02T07:00:00+01:00", returnAt: "2026-12-08T20:00:00+00:00" }), // ida fuera
      offer({ price: 40, departAt: "2026-12-05T07:00:00+01:00", returnAt: "2026-12-10T20:00:00+00:00" }), // vuelta fuera
      offer({ price: 30, departAt: "2026-12-05T07:00:00+01:00", returnAt: "2026-12-08T20:00:00+00:00", transfers: 1 }),
    ];
    expect(collectMatches(offers, europe, TODAY).map((m) => m.price)).toEqual([70, 90]);
  });
});

describe("pickAlerts", () => {
  const m = (key: string, price: number) => ({ key, price }) as WatchMatch;

  it("con precio máximo avisa de los que están por debajo, sin repetir", () => {
    const matches = [m("a", 80), m("b", 110), m("c", 130)];
    expect(pickAlerts(matches, europe, new Map()).map((x) => x.match.key)).toEqual(["a", "b"]);
    expect(pickAlerts(matches, europe, new Map([["a", 80], ["b", 110]]))).toEqual([]);
    // re-aviso si baja ≥ 5 %
    expect(pickAlerts([m("a", 75)], europe, new Map([["a", 80]])).map((x) => x.reason)).toEqual(["under_max"]);
  });

  it("sin precio máximo avisa sólo de nuevos mínimos", () => {
    expect(pickAlerts([m("a", 900)], argentina, new Map())[0]?.reason).toBe("new_low");
    expect(pickAlerts([m("b", 880)], argentina, new Map([["a", 900]]))).toEqual([]);
    expect(pickAlerts([m("b", 850)], argentina, new Map([["a", 900]]))[0]?.match.key).toBe("b");
  });
});

describe("integración con la fuente sintética", () => {
  it("encuentra vuelos de larga distancia con escala en la ventana", async () => {
    const src = new FixtureSource(1);
    const offers = (await Promise.all(planQueries(argentina, TODAY).map((q) => src.search(q)))).flat();
    const matches = collectMatches(offers, argentina, TODAY);
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.every((x) => x.transfers <= 1 && x.returnTransfers <= 1)).toBe(true);
  });

  it("caduca cuando la ventana de ida ha pasado", () => {
    expect(isExpired(europe, "2026-12-07")).toBe(false);
    expect(isExpired(europe, "2026-12-08")).toBe(true);
  });
});

describe("buildCalendar", () => {
  it("guarda el más barato por día de salida con estancias parecidas", async () => {
    const { buildCalendar } = await import("../src/core/watch");
    // europe: 05/12 → 08/12 (3 noches), márgenes 2+1 → tolerancia ±3 noches → 0..6
    const offers = [
      offer({ price: 90, departAt: "2026-12-10T07:00:00+01:00", returnAt: "2026-12-13T20:00:00+00:00" }),
      offer({ price: 70, departAt: "2026-12-10T18:00:00+01:00", returnAt: "2026-12-12T20:00:00+00:00" }),
      offer({ price: 40, departAt: "2026-12-11T07:00:00+01:00", returnAt: "2026-12-25T20:00:00+00:00" }), // 14 noches: fuera
      offer({ price: 30, departAt: "2026-12-12T07:00:00+01:00", returnAt: "2026-12-14T20:00:00+00:00", transfers: 1 }), // escala
      offer({ price: 55, departAt: "2027-01-03T07:00:00+01:00", returnAt: "2027-01-05T20:00:00+00:00" }), // otro mes
    ];
    const cal = buildCalendar(offers, europe, TODAY);
    expect(cal.months).toEqual(["2026-12"]);
    expect([cal.nightsMin, cal.nightsMax]).toEqual([0, 6]);
    expect(cal.days).toHaveLength(1);
    expect(cal.days[0]).toMatchObject({ date: "2026-12-10", price: 70, nights: 2, stops: 0 });
  });
});

describe("alertas de fechas flexibles", () => {
  const flex: WatchInput = {
    ...argentina,
    name: "Argentina cuando sea",
    dateMode: "flexible",
    departDate: "",
    departFlex: 0,
    returnDate: "",
    returnFlex: 0,
    horizonMonths: 3,
    nightsMin: 14,
    nightsMax: 28,
  };

  it("valida y aplica valores por defecto", () => {
    const v = validateWatch({ kind: "longhaul", dateMode: "flexible", origins: ["BCN"], destinations: "BUE" }, TODAY);
    expect(v.ok && [v.value.horizonMonths, v.value.nightsMin, v.value.nightsMax, v.value.departDate]).toEqual([6, 10, 30, ""]);
    expect(validateWatch({ ...flex, nightsMin: 20, nightsMax: 10 }, TODAY).ok).toBe(false);
    expect(validateWatch({ ...flex, horizonMonths: 13 }, TODAY).ok).toBe(false);
    // 6 orígenes × 1 destino × 6 meses = 36 consultas > 24
    expect(validateWatch({ ...flex, origins: ["MPL", "MRS", "FNI", "BCN", "MAD", "PAR"], horizonMonths: 6 }, TODAY).ok).toBe(false);
  });

  it("consulta cada mes del horizonte sin fijar la vuelta", () => {
    const q = planQueries(flex, TODAY);
    expect(q.map((x) => x.departure)).toEqual(["2026-11", "2026-12", "2027-01", "2026-11", "2026-12", "2027-01"]);
    expect(q.every((x) => x.return === undefined && !x.directOnly)).toBe(true);
  });

  it("filtra por rango de noches y horizonte, y no caduca", () => {
    const ok = offer({ price: 800, transfers: 1, returnTransfers: 1, departAt: "2026-12-10T10:00:00+01:00", returnAt: "2026-12-30T13:00:00-03:00" });
    const short = offer({ price: 500, departAt: "2026-12-10T10:00:00+01:00", returnAt: "2026-12-15T13:00:00-03:00" });
    const late = offer({ price: 400, departAt: "2027-02-10T10:00:00+01:00", returnAt: "2027-02-28T13:00:00-03:00" });
    const past = offer({ price: 300, departAt: "2026-11-20T10:00:00+01:00", returnAt: "2026-12-10T13:00:00-03:00" });
    expect(collectMatches([ok, short, late, past], flex, TODAY).map((m) => m.price)).toEqual([800]);
    expect(isExpired(flex, "2030-01-01")).toBe(false);
  });

  it("el calendario cubre todos los meses vigilados", async () => {
    const { buildCalendar } = await import("../src/core/watch");
    expect(buildCalendar([], flex, TODAY).months).toEqual(["2026-11", "2026-12", "2027-01"]);
  });
});

describe("precios de referencia", () => {
  const m = (key: string, price: number) => ({ key, price }) as WatchMatch;

  it("avisa por debajo de la mediana de tus referencias menos el %", async () => {
    const { referenceMedian, referenceThreshold } = await import("../src/core/watch");
    const med = referenceMedian([900, 850, 1000]);
    expect(med).toBe(900);
    expect(referenceThreshold(med, argentina)).toBe(765); // −15 %
    const got = pickAlerts([m("a", 700), m("b", 780)], argentina, new Map(), med);
    expect(got).toEqual([{ match: m("a", 700), reason: "below_ref" }]);
  });

  it("combina precio máximo y referencias: vale el umbral más alto", () => {
    const w = { ...argentina, maxPrice: 650 };
    const got = pickAlerts([m("a", 600), m("b", 700), m("c", 800)], w, new Map(), 900);
    expect(got.map((x) => [x.match.key, x.reason])).toEqual([["a", "under_max"], ["b", "below_ref"]]);
  });

  it("valida referencias", async () => {
    const { validateRef } = await import("../src/core/watch");
    expect(validateRef({ price: "849.6", note: "  Iberia web " }, TODAY)).toEqual({ ok: true, value: { price: 850, seenOn: TODAY, note: "Iberia web" } });
    expect(validateRef({ price: 0 }, TODAY).ok).toBe(false);
    expect(validateRef({ price: 800, seenOn: "2027-01-01" }, TODAY).ok).toBe(false);
  });
});

describe("modo periodo disponible (range)", () => {
  const range: WatchInput = {
    ...argentina,
    name: "Argentina",
    dateMode: "range",
    origins: ["MRS"],
    destinations: ["BUE"],
    departDate: "2027-01-10",
    returnDate: "2027-03-15",
    departFlex: 0,
    returnFlex: 0,
    nightsMin: 14,
    nightsMax: 28,
    maxStops: 1,
  };

  it("valida y planifica un mes por cada mes con salidas posibles", async () => {
    const v = validateWatch({ ...range, nightsMin: "14", nightsMax: "28" }, TODAY);
    expect(v.ok && v.value.dateMode).toBe("range");
    // última salida posible = 15/03 − 14 noches = 01/03
    expect(planQueries(range, TODAY).map((q) => q.departure)).toEqual(["2027-01", "2027-02", "2027-03"]);
    expect(planQueries(range, TODAY).every((q) => q.return === undefined)).toBe(true);
  });

  it("rechaza periodos imposibles", () => {
    expect(validateWatch({ ...range, returnDate: "2027-01-05" }, TODAY).ok).toBe(false);
    expect(validateWatch({ ...range, returnDate: "2027-01-20" }, TODAY).ok).toBe(false); // no caben 14 noches
    expect(validateWatch({ ...range, departDate: "2026-01-01", returnDate: "2026-11-20" }, TODAY).ok).toBe(false); // ya pasó
  });

  it("solo acepta viajes dentro del periodo y con las noches pedidas", () => {
    const ok = offer({ departAt: "2027-01-12T10:00:00+01:00", returnAt: "2027-01-30T10:00:00-03:00", transfers: 1, returnTransfers: 1 });
    const tooEarly = offer({ departAt: "2027-01-08T10:00:00+01:00", returnAt: "2027-01-25T10:00:00-03:00" });
    const tooLate = offer({ departAt: "2027-03-05T10:00:00+01:00", returnAt: "2027-03-20T10:00:00-03:00" });
    const tooShort = offer({ departAt: "2027-02-01T10:00:00+01:00", returnAt: "2027-02-08T10:00:00-03:00" });
    expect(collectMatches([ok, tooEarly, tooLate, tooShort], range, TODAY).map((m) => m.departAt)).toEqual([ok.departAt]);
  });

  it("caduca cuando ya no caben las noches mínimas", () => {
    expect(isExpired(range, TODAY)).toBe(false);
    expect(isExpired(range, "2027-03-01")).toBe(true);
  });

  it("nombre automático con ciudades", async () => {
    const { autoWatchName } = await import("../src/core/watch");
    const names: Record<string, string> = { MRS: "Marsella", BUE: "Buenos Aires" };
    expect(autoWatchName(["MRS"], ["BUE"])).toBe("MRS → BUE");
    expect(autoWatchName(["MRS"], ["BUE"], (c) => names[c] ?? c)).toBe("Marsella → Buenos Aires");
  });
});
