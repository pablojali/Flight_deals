-- Alertas de fechas flexibles (vigilar un destino durante meses).
ALTER TABLE watches ADD COLUMN date_mode TEXT NOT NULL DEFAULT 'fixed';
ALTER TABLE watches ADD COLUMN horizon_months INTEGER NOT NULL DEFAULT 6;
ALTER TABLE watches ADD COLUMN nights_min INTEGER NOT NULL DEFAULT 0;
ALTER TABLE watches ADD COLUMN nights_max INTEGER NOT NULL DEFAULT 0;
-- % por debajo de tus precios de referencia para avisar.
ALTER TABLE watches ADD COLUMN ref_discount INTEGER NOT NULL DEFAULT 15;

-- Precios de referencia que apuntas a mano (vistos en otras webs, agencias…).
CREATE TABLE IF NOT EXISTS watch_refs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  watch_id   INTEGER NOT NULL,
  price      INTEGER NOT NULL,
  seen_on    TEXT    NOT NULL, -- YYYY-MM-DD
  note       TEXT    NOT NULL DEFAULT '',
  created_at TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_watch_refs_watch ON watch_refs (watch_id);
