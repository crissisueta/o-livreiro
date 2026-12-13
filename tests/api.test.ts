import assert from "node:assert/strict";
import test from "node:test";
import { handleRequest, onRequest } from "../functions/api/[[path]].ts";

type BoundStatement = {
  query: string;
  values: unknown[];
};

const changed = (changes=0) => ({ results: [], success: true, meta: { changes } });

class FakeStatement {
  private values: unknown[] = [];

  constructor(private readonly db: FakeDatabase, private readonly query: string) {}

  bind(...values: unknown[]) {
    this.values = values;
    return this;
  }

  async first<T>() {
    this.db.statements.push({ query: this.query, values: this.values });
    if (this.query.includes("INSERT INTO rate_limits")) return { request_count: this.db.requestCount } as T;
    if (this.query.includes("SELECT id, title FROM books WHERE id = ? AND availability")) {
      return this.db.bookAvailable ? { id: "LV-001", title: "Dom Casmurro" } as T : null;
    }
    if (this.query.includes("SELECT title FROM books WHERE id = ?")) {
      return this.db.bookExists ? { title: "Dom Casmurro" } as T : null;
    }
    if (this.query.includes("SELECT id, status, expires_at FROM reservations WHERE id = ?")) {
      return { id: this.values[0], status: "pending", expires_at: "2030-01-01T00:00:00.000Z" } as T;
    }
    return null;
  }

  async all<T>() {
    this.db.statements.push({ query: this.query, values: this.values });
    return { results: [] as T[], success: true, meta: { changes: 0 } };
  }

  async run() {
    this.db.statements.push({ query: this.query, values: this.values });
    return changed(this.query.includes("INSERT INTO wishlist_entries") ? 1 : 0);
  }

  record(): BoundStatement {
    return { query: this.query, values: this.values };
  }
}

class FakeDatabase {
  statements: BoundStatement[] = [];
  bookAvailable = true;
  bookExists = true;
  requestCount = 1;
  reservationBatchChanges = [1, 1];

  prepare(query: string) {
    return new FakeStatement(this, query);
  }

  async batch(statements: FakeStatement[]) {
    this.statements.push(...statements.map(statement => statement.record()));
    return this.reservationBatchChanges.map(changed);
  }
}

function request(path: string, method="GET", body?: unknown, headers: Record<string, string>={}) {
  return new Request(`https://livraria.test${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test("reservation validates required fields before looking up or writing a book", async () => {
  const db = new FakeDatabase();
  const response = await handleRequest(request("/api/reservations", "POST", { name: "Ana" }), { DB: db });
  assert.equal(response.status, 400);
  assert.equal(db.statements.some(statement => statement.query.includes("FROM books")), false);
  assert.equal(db.statements.some(statement => statement.query.includes("INSERT INTO reservations")), false);
});

test("customer request bodies have a strict size limit", async () => {
  const db = new FakeDatabase();
  const response = await handleRequest(
    request("/api/wishlist", "POST", { comments: "x".repeat(17_000) }),
    { DB: db },
  );
  assert.equal(response.status, 413);
});

test("reservation returns only a pending receipt and never exposes customer data", async () => {
  const db = new FakeDatabase();
  const response = await handleRequest(
    request("/api/reservations", "POST", {
      name: "Ana Silva",
      contact: "+55 11 99999-1234",
      book_id: "LV-001",
    }, { "CF-Connecting-IP": "198.51.100.10" }),
    { DB: db },
  );
  const receipt = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 201);
  assert.equal(receipt.status, "pending");
  assert.ok(receipt.id);
  assert.equal("name" in receipt, false);
  assert.equal("contact" in receipt, false);
});

test("reservation rejects unavailable books without writing a reservation", async () => {
  const db = new FakeDatabase();
  db.bookAvailable = false;
  const response = await handleRequest(
    request("/api/reservations", "POST", {
      name: "Ana Silva",
      contact: "11999991234",
      book_id: "LV-001",
    }, { "CF-Connecting-IP": "198.51.100.11" }),
    { DB: db },
  );
  assert.equal(response.status, 409);
  assert.equal(db.statements.some(statement => statement.query.startsWith("INSERT INTO reservations")), false);
});

test("reservation rejects a concurrent request when the atomic book claim is lost", async () => {
  const db = new FakeDatabase();
  db.reservationBatchChanges = [0, 0];
  const response = await handleRequest(
    request("/api/reservations", "POST", {
      name: "Ana Silva",
      contact: "11999991234",
      book_id: "LV-001",
    }, { "CF-Connecting-IP": "198.51.100.12" }),
    { DB: db },
  );
  assert.equal(response.status, 409);
});

test("public request endpoint applies a per-minute rate limit", async () => {
  const db = new FakeDatabase();
  db.requestCount = 7;
  const response = await handleRequest(
    request("/api/reservations", "POST", {
      name: "Ana Silva",
      contact: "11999991234",
      book_id: "LV-001",
    }, { "CF-Connecting-IP": "198.51.100.13" }),
    { DB: db },
  );
  assert.equal(response.status, 429);
});

test("public reservation lookup exposes status and expiry but not personal information", async () => {
  const db = new FakeDatabase();
  const response = await handleRequest(
    request("/api/reservations/123e4567-e89b-12d3-a456-426614174000"),
    { DB: db },
  );
  const result = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(result).sort(), ["expires_at", "id", "status"]);
});

test("admin routes reject requests without the server-side bearer secret", async () => {
  const db = new FakeDatabase();
  const response = await handleRequest(
    request("/api/admin/reservations"),
    { DB: db, ADMIN_TOKEN: "private-token" },
  );
  assert.equal(response.status, 401);
  assert.equal(db.statements.length, 0);
});

test("catalogue search is bound as a SQL parameter", async () => {
  const db = new FakeDatabase();
  const term = "x%' OR 1=1 --";
  await handleRequest(request(`/api/books?q=${encodeURIComponent(term)}`), { DB: db });
  const query = db.statements.find(statement => statement.query.includes("FROM books b"));
  assert.ok(query);
  assert.equal(query.values[0], `%${term.replace(/[\\%_]/g, "\\$&")}%`);
  assert.equal(query.query.includes(term), false);
});

test("cross-origin requests are denied unless explicitly allowed", async () => {
  const response = await onRequest({
    request: request("/api/categories", "GET", undefined, { Origin: "https://attacker.example" }),
    env: { DB: new FakeDatabase(), ALLOWED_ORIGINS: "https://livraria.test" },
    waitUntil() {},
  });
  assert.equal(response.status, 403);
});
