CREATE TABLE profit_trigger_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  position_id INTEGER NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL,
  target_net_pnl REAL NOT NULL,
  trigger_price REAL,
  status TEXT NOT NULL,
  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL,
  last_checked_ms INTEGER NOT NULL DEFAULT 0,
  last_price REAL,
  last_est_net_pnl REAL,
  last_market_age_ms INTEGER,
  last_check_note TEXT NOT NULL DEFAULT '',
  check_log TEXT NOT NULL DEFAULT '[]',
  last_candle_t INTEGER NOT NULL DEFAULT 0,
  last_candle_check_ms INTEGER NOT NULL DEFAULT 0,
  triggered_ms INTEGER,
  triggered_price REAL,
  triggered_net_pnl REAL,
  cancelled_ms INTEGER,
  cancel_reason TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE INDEX profit_trigger_rules_position_idx ON profit_trigger_rules (position_id, status);
--> statement-breakpoint
CREATE INDEX profit_trigger_rules_status_idx ON profit_trigger_rules (status, updated_ms);
