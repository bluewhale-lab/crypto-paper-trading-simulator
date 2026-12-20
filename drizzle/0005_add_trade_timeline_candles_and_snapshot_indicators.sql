ALTER TABLE trade_reviews ADD COLUMN open_oi REAL;
--> statement-breakpoint
ALTER TABLE trade_reviews ADD COLUMN close_oi REAL;
--> statement-breakpoint
ALTER TABLE trade_reviews ADD COLUMN open_indicators TEXT;
--> statement-breakpoint
ALTER TABLE trade_reviews ADD COLUMN close_indicators TEXT;
--> statement-breakpoint
ALTER TABLE trade_reviews ADD COLUMN timeline_synced_ms INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE trade_timeline_candles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  review_id INTEGER NOT NULL,
  phase TEXT NOT NULL,
  interval_min INTEGER NOT NULL,
  t INTEGER NOT NULL,
  o REAL NOT NULL,
  h REAL NOT NULL,
  l REAL NOT NULL,
  c REAL NOT NULL,
  v REAL NOT NULL,
  oi REAL,
  funding_rate REAL,
  upnl REAL,
  source TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE UNIQUE INDEX trade_timeline_unique_idx ON trade_timeline_candles (review_id, phase, interval_min, t);
--> statement-breakpoint
CREATE INDEX trade_timeline_review_idx ON trade_timeline_candles (review_id, t);
--> statement-breakpoint
CREATE INDEX trade_timeline_degrade_idx ON trade_timeline_candles (interval_min, t);
