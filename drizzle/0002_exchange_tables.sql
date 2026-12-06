DROP TABLE entries;
--> statement-breakpoint
CREATE TABLE account_state (
  id INTEGER PRIMARY KEY,
  cash REAL NOT NULL,
  equity_curve TEXT NOT NULL DEFAULT '[]',
  last_funding_ms INTEGER NOT NULL DEFAULT 0,
  last_check_ms INTEGER NOT NULL DEFAULT 0,
  round_started_ms INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE spot_holdings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL UNIQUE,
  qty REAL NOT NULL,
  avg_cost REAL NOT NULL
);
--> statement-breakpoint
CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  market TEXT NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL,
  type TEXT NOT NULL,
  limit_price REAL,
  ref_price REAL,
  qty REAL NOT NULL,
  amount_usdt REAL NOT NULL,
  leverage INTEGER,
  margin REAL,
  status TEXT NOT NULL,
  fill_price REAL,
  fee REAL NOT NULL DEFAULT 0,
  slippage_cost REAL NOT NULL DEFAULT 0,
  gross_pnl REAL,
  funding_total REAL NOT NULL DEFAULT 0,
  net_pnl REAL,
  position_id INTEGER,
  note TEXT NOT NULL DEFAULT '',
  created_ms INTEGER NOT NULL,
  filled_ms INTEGER
);
--> statement-breakpoint
CREATE TABLE futures_positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL,
  leverage INTEGER NOT NULL,
  qty REAL NOT NULL,
  entry_price REAL NOT NULL,
  ref_entry_price REAL NOT NULL,
  open_slippage REAL NOT NULL DEFAULT 0,
  margin REAL NOT NULL,
  open_fee REAL NOT NULL,
  funding_paid REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  close_price REAL,
  close_fee REAL NOT NULL DEFAULT 0,
  gross_pnl REAL,
  net_pnl REAL,
  opened_ms INTEGER NOT NULL,
  closed_ms INTEGER
);
--> statement-breakpoint
CREATE TABLE bills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  symbol TEXT,
  description TEXT NOT NULL,
  gross_pnl REAL NOT NULL DEFAULT 0,
  fee REAL NOT NULL DEFAULT 0,
  slippage REAL NOT NULL DEFAULT 0,
  funding REAL NOT NULL DEFAULT 0,
  net REAL NOT NULL DEFAULT 0,
  created_ms INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE history_rounds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  final_equity REAL NOT NULL,
  total_pnl REAL NOT NULL,
  trade_count INTEGER NOT NULL,
  liquidation_count INTEGER NOT NULL,
  started_ms INTEGER NOT NULL,
  ended_ms INTEGER NOT NULL
);
