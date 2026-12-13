PRAGMA foreign_keys = ON;

CREATE TABLE categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE books (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  author TEXT NOT NULL CHECK (length(author) BETWEEN 1 AND 160),
  publisher TEXT NOT NULL DEFAULT '',
  publication_year INTEGER,
  description TEXT NOT NULL DEFAULT '',
  price REAL NOT NULL CHECK (price >= 0),
  book_condition TEXT NOT NULL CHECK (book_condition IN ('Excelente', 'Bom', 'Regular', 'Ruim')),
  category_id INTEGER REFERENCES categories(id) ON UPDATE CASCADE ON DELETE SET NULL,
  cover_image TEXT NOT NULL DEFAULT '',
  availability TEXT NOT NULL DEFAULT 'available'
    CHECK (availability IN ('available', 'reserved', 'sold')),
  featured INTEGER NOT NULL DEFAULT 0 CHECK (featured IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE reservations (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  book_title TEXT NOT NULL,
  customer_name TEXT NOT NULL CHECK (length(customer_name) BETWEEN 2 AND 120),
  customer_contact TEXT NOT NULL CHECK (length(customer_contact) BETWEEN 8 AND 30),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'completed', 'cancelled', 'expired')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX one_active_reservation_per_book
  ON reservations(book_id) WHERE status IN ('pending', 'approved');
CREATE INDEX reservations_status_created ON reservations(status, created_at DESC);
CREATE INDEX reservations_expiry ON reservations(status, expires_at);

CREATE TABLE wishlist_entries (
  id TEXT PRIMARY KEY,
  book_id TEXT REFERENCES books(id) ON UPDATE CASCADE ON DELETE SET NULL,
  desired_title TEXT NOT NULL CHECK (length(desired_title) BETWEEN 1 AND 200),
  desired_author TEXT NOT NULL DEFAULT '',
  customer_name TEXT NOT NULL CHECK (length(customer_name) BETWEEN 2 AND 120),
  customer_contact TEXT NOT NULL CHECK (length(customer_contact) BETWEEN 8 AND 30),
  comments TEXT NOT NULL DEFAULT '' CHECK (length(comments) <= 1000),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'fulfilled', 'unavailable')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX wishlist_status_created ON wishlist_entries(status, created_at DESC);

CREATE TABLE rate_limits (
  bucket TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL CHECK (request_count > 0)
);
