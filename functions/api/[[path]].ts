interface D1Result<T = unknown> {
  results: T[];
  success: boolean;
  meta: { changes: number };
}

interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

interface D1Database {
  prepare(query: string): D1Statement;
  batch(statements: D1Statement[]): Promise<D1Result[]>;
}

interface Env {
  DB: D1Database;
  ADMIN_TOKEN?: string;
  ALLOWED_ORIGINS?: string;
}

interface PagesContext<E> {
  request: Request;
  env: E;
  waitUntil(promise: Promise<unknown>): void;
}

type PagesFunction<E> = (context: PagesContext<E>) => Response | Promise<Response>;

interface BookRow {
  id: string;
  title: string;
  author: string;
  publisher: string;
  publication_year: number | null;
  description: string;
  price: number;
  book_condition: string;
  category_id: number | null;
  category: string | null;
  category_slug: string | null;
  cover_image: string;
  availability: "available" | "reserved" | "sold";
  featured: number;
  created_at: string;
  updated_at: string;
}

const BOOK_FIELDS = `b.id, b.title, b.author, b.publisher, b.publication_year,
  b.description, b.price, b.book_condition, b.category_id, c.name AS category,
  c.slug AS category_slug, b.cover_image, b.availability, b.featured,
  b.created_at, b.updated_at`;
const CONDITIONS = new Set(["Excelente", "Bom", "Regular", "Ruim"]);
const AVAILABILITY = new Set(["available", "reserved", "sold"]);
const ACTIVE_RESERVATIONS = "'pending', 'approved'";
const PUBLIC_RESERVATION_RATE = 6;
const PUBLIC_WISHLIST_RATE = 8;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function error(message: string, status: number): Response {
  return json({ error: message }, status);
}

function recordBook(row: BookRow) {
  return {
    id: row.id,
    title: row.title,
    author: row.author,
    publisher: row.publisher,
    year: row.publication_year,
    description: row.description,
    price: row.price,
    condition: row.book_condition,
    category: row.category,
    genre: row.category,
    cover: row.cover_image,
    availability: row.availability,
    available: row.availability === "available",
    featured: Boolean(row.featured),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function text(value: unknown, maximum: number): string | null {
  if (typeof value !== "string") return null;
  const result = value.trim();
  return result.length > 0 && result.length <= maximum ? result : null;
}

function optionalText(value: unknown, maximum: number): string | null {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string") return null;
  const result = value.trim();
  return result.length <= maximum ? result : null;
}

function validContact(value: unknown): string | null {
  const contact = text(value, 30);
  if (!contact || !/^[0-9+() .-]{8,30}$/.test(contact) || contact.replace(/\D/g, "").length < 8) return null;
  return contact;
}

function validCover(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return "";
  const cover = text(value, 1000);
  if (!cover) return null;
  if (/^images\/[a-zA-Z0-9._/-]+$/.test(cover) && !cover.includes("..")) return cover;
  try {
    const url = new URL(cover);
    return url.protocol === "https:" ? cover : null;
  } catch {
    return null;
  }
}

async function jsonBody(request: Request): Promise<Record<string, unknown> | Response> {
  const declaredLength = Number(request.headers.get("Content-Length") || 0);
  if (declaredLength > 16_384) return error("O conteúdo excede o limite permitido.", 413);
  const body = await request.text();
  if (new TextEncoder().encode(body).byteLength > 16_384) {
    return error("O conteúdo excede o limite permitido.", 413);
  }
  try {
    const data: unknown = JSON.parse(body);
    if (data && typeof data === "object" && !Array.isArray(data)) {
      return data as Record<string, unknown>;
    }
  } catch {
    return error("Envie um corpo JSON válido.", 400);
  }
  return error("Envie um objeto JSON válido.", 400);
}

function validateBook(input: Record<string, unknown>) {
  const title = text(input.title, 200);
  const author = text(input.author, 160);
  const publisher = optionalText(input.publisher, 160);
  const description = optionalText(input.description, 4000);
  const category = optionalText(input.category ?? input.genre, 100);
  const cover = validCover(input.cover ?? input.cover_image);
  const condition = input.condition ?? input.book_condition;
  const price = Number(input.price);
  const yearValue = input.year ?? input.publication_year;
  const year = yearValue === "" || yearValue === null || yearValue === undefined ? null : Number(yearValue);
  const availability = input.availability ??
    (input.available === false ? "sold" : input.available === true ? "available" : "available");
  if (!title || !author || publisher === null || description === null || category === null || cover === null) {
    return { error: "Preencha título e autor; os demais campos devem ter formatos válidos." };
  }
  if (!Number.isFinite(price) || price < 0 || price > 1_000_000) {
    return { error: "O preço deve ser um número entre 0 e 1.000.000." };
  }
  if (year !== null && (!Number.isInteger(year) || year < 0 || year > 9999)) {
    return { error: "O ano de publicação é inválido." };
  }
  if (typeof condition !== "string" || !CONDITIONS.has(condition)) {
    return { error: "Condição inválida." };
  }
  if (typeof availability !== "string" || !AVAILABILITY.has(availability)) {
    return { error: "Disponibilidade inválida." };
  }
  return {
    value: {
      title, author, publisher, description, category, cover, condition, price, year,
      availability, featured: input.featured === true || input.featured === 1 || input.featured === "true",
    },
  };
}

async function expireReservations(db: D1Database): Promise<void> {
  const timestamp = new Date().toISOString();
  const expired = await db.prepare(
    `UPDATE reservations SET status = 'expired', updated_at = ?
     WHERE status = 'pending' AND expires_at <= ? RETURNING book_id`,
  ).bind(timestamp, timestamp).all<{ book_id: string }>();
  const bookIds = [...new Set(expired.results.map(row => row.book_id))];
  for (const bookId of bookIds) {
    await db.prepare(
      `UPDATE books SET availability = 'available', updated_at = ?
       WHERE id = ? AND availability = 'reserved'
         AND NOT EXISTS (
           SELECT 1 FROM reservations r
           WHERE r.book_id = books.id AND r.status IN (${ACTIVE_RESERVATIONS})
         )`,
    ).bind(timestamp, bookId).run();
  }
}

async function applyRateLimit(request: Request, db: D1Database, key: string, limit: number): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const windowStart = Math.floor(now / 60) * 60;
  const clientIp = request.headers.get("CF-Connecting-IP") || "unknown";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${clientIp}:${key}`));
  const bucket = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  await db.prepare("DELETE FROM rate_limits WHERE window_start < ?").bind(now - 3600).run();
  const result = await db.prepare(
    `INSERT INTO rate_limits (bucket, window_start, request_count) VALUES (?, ?, 1)
     ON CONFLICT(bucket) DO UPDATE SET
       request_count = CASE WHEN rate_limits.window_start = excluded.window_start
         THEN rate_limits.request_count + 1 ELSE 1 END,
       window_start = excluded.window_start
     RETURNING request_count`,
  ).bind(bucket, windowStart).first<{ request_count: number }>();
  return (result?.request_count ?? limit + 1) <= limit;
}

async function validAdmin(request: Request, env: Env): Promise<boolean> {
  const expected = env.ADMIN_TOKEN;
  const actual = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!expected || !actual) return false;
  const digest = async (value: string) => new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
  );
  const [left, right] = await Promise.all([digest(expected), digest(actual)]);
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left[index] ^ right[index];
  return difference === 0;
}

function withCors(response: Response, request: Request, env: Env): Response {
  const headers = new Headers(response.headers);
  const origin = request.headers.get("Origin");
  if (origin) {
    const allowed = new Set((env.ALLOWED_ORIGINS || "").split(",").map(value => value.trim()).filter(Boolean));
    if (origin === new URL(request.url).origin || allowed.has(origin)) {
      headers.set("Access-Control-Allow-Origin", origin);
      headers.set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
      headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
      headers.set("Access-Control-Max-Age", "86400");
      headers.append("Vary", "Origin");
    } else {
      return error("Origem não permitida.", 403);
    }
  }
  return new Response(response.body, { status: response.status, headers });
}

async function getBooks(request: Request, db: D1Database, admin = false): Promise<Response> {
  const url = new URL(request.url);
  const search = (url.searchParams.get("q") || "").trim().slice(0, 100);
  const category = (url.searchParams.get("category") || "").trim().slice(0, 100);
  const availability = url.searchParams.get("availability");
  const sortBy = url.searchParams.get("sort") || "recent";
  const orderBy: Record<string, string> = {
    recent: "b.created_at DESC",
    title: "b.title COLLATE NOCASE ASC",
    "price-low": "b.price ASC",
    "price-high": "b.price DESC",
  };
  const conditions: string[] = [];
  const bindings: unknown[] = [];
  if (!admin) conditions.push("b.availability != 'sold'");
  if (availability && admin && AVAILABILITY.has(availability)) {
    conditions.push("b.availability = ?");
    bindings.push(availability);
  }
  if (search) {
    conditions.push("(b.title LIKE ? ESCAPE '\\' OR b.author LIKE ? ESCAPE '\\')");
    const escaped = search.replace(/[\\%_]/g, "\\$&");
    bindings.push(`%${escaped}%`, `%${escaped}%`);
  }
  if (category) {
    conditions.push("(c.slug = ? OR c.name = ?)");
    bindings.push(category, category);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const order = orderBy[sortBy] || orderBy.recent;
  const result = await db.prepare(
    `SELECT ${BOOK_FIELDS} FROM books b LEFT JOIN categories c ON c.id = b.category_id
     ${where} ORDER BY ${order} LIMIT 250`,
  ).bind(...bindings).all<BookRow>();
  return json(result.results.map(recordBook));
}

async function createReservation(request: Request, env: Env): Promise<Response> {
  if (!await applyRateLimit(request, env.DB, "reservations", PUBLIC_RESERVATION_RATE)) {
    return error("Muitas tentativas. Aguarde um minuto e tente novamente.", 429);
  }
  const data = await jsonBody(request);
  if (data instanceof Response) return data;
  const name = text(data.name, 120);
  const contact = validContact(data.contact);
  const bookId = text(data.book_id, 80);
  if (!name || name.length < 2 || !contact || !bookId) {
    return error("Nome, WhatsApp válido e identificador do livro são obrigatórios.", 400);
  }
  await expireReservations(env.DB);
  const book = await env.DB.prepare(
    `SELECT id, title FROM books WHERE id = ? AND availability = 'available'`,
  ).bind(bookId).first<{ id: string; title: string }>();
  if (!book) return error("Este livro não está disponível para reserva.", 409);

  const id = crypto.randomUUID();
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + 48 * 60 * 60 * 1000).toISOString();
  const timestamp = createdAt.toISOString();
  try {
    const results = await env.DB.batch([
      env.DB.prepare(
        `UPDATE books SET availability = 'reserved', updated_at = ?
         WHERE id = ? AND availability = 'available'
           AND NOT EXISTS (SELECT 1 FROM reservations
             WHERE book_id = ? AND status IN (${ACTIVE_RESERVATIONS}))`,
      ).bind(timestamp, bookId, bookId),
      env.DB.prepare(
        `INSERT INTO reservations (id, book_id, book_title, customer_name, customer_contact, status, created_at, expires_at, updated_at)
         SELECT ?, id, title, ?, ?, 'pending', ?, ?, ?
         FROM books WHERE id = ? AND availability = 'reserved'
           AND NOT EXISTS (SELECT 1 FROM reservations
             WHERE book_id = ? AND status IN (${ACTIVE_RESERVATIONS}))`,
      ).bind(id, name, contact, timestamp, expiresAt, timestamp, bookId, bookId),
    ]);
    if (results[0].meta.changes !== 1 || results[1].meta.changes !== 1) {
      return error("Este livro já foi reservado por outra pessoa.", 409);
    }
  } catch (cause) {
    if (String(cause).toLowerCase().includes("unique")) {
      return error("Este livro já possui uma reserva ativa.", 409);
    }
    throw cause;
  }
  return json({ id, status: "pending", expires_at: expiresAt }, 201);
}

async function createWishlist(request: Request, env: Env): Promise<Response> {
  if (!await applyRateLimit(request, env.DB, "wishlist", PUBLIC_WISHLIST_RATE)) {
    return error("Muitas tentativas. Aguarde um minuto e tente novamente.", 429);
  }
  const data = await jsonBody(request);
  if (data instanceof Response) return data;
  const name = text(data.name, 120);
  const contact = validContact(data.contact);
  const bookId = data.book_id ? text(data.book_id, 80) : null;
  const desiredTitle = text(data.title, 200);
  const desiredAuthor = optionalText(data.author, 160);
  const comments = optionalText(data.comments, 1000);
  if (!name || name.length < 2 || !contact || (data.book_id && !bookId) ||
      (!desiredTitle && !bookId) || desiredAuthor === null || comments === null) {
    return error("Informe nome, WhatsApp válido e o livro desejado.", 400);
  }
  let title = desiredTitle || "";
  if (bookId) {
    const book = await env.DB.prepare("SELECT title FROM books WHERE id = ?").bind(bookId)
      .first<{ title: string }>();
    if (!book) return error("Livro não encontrado.", 404);
    title ||= book.title;
  }
  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO wishlist_entries
      (id, book_id, desired_title, desired_author, customer_name, customer_contact, comments)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, bookId, title, desiredAuthor, name, contact, comments).run();
  return json({ id, status: "pending" }, 201);
}

async function publicReservation(id: string, db: D1Database): Promise<Response> {
  await expireReservations(db);
  const reservation = await db.prepare(
    "SELECT id, status, expires_at FROM reservations WHERE id = ?",
  ).bind(id).first<{ id: string; status: string; expires_at: string }>();
  return reservation ? json(reservation) : error("Reserva não encontrada.", 404);
}

async function adminRequest(request: Request, env: Env, path: string): Promise<Response> {
  if (!await validAdmin(request, env)) return error("Não autorizado.", 401);
  const { DB: db } = env;
  await expireReservations(db);

  if (path === "/admin/dashboard" && request.method === "GET") {
    const row = await db.prepare(
      `SELECT
        (SELECT COUNT(*) FROM books) AS total,
        (SELECT COUNT(*) FROM books WHERE availability = 'available') AS available,
        (SELECT COUNT(*) FROM books WHERE availability = 'reserved') AS reserved,
        (SELECT COUNT(*) FROM reservations WHERE status = 'pending') AS pending_reservations,
        (SELECT COUNT(*) FROM wishlist_entries WHERE status = 'pending') AS pending_wishes`,
    ).first<Record<string, number>>();
    return json(row);
  }
  if (path === "/admin/books" && request.method === "GET") {
    return getBooks(request, db, true);
  }
  if (path === "/admin/categories" && request.method === "GET") {
    const categories = await db.prepare("SELECT id, name, slug FROM categories ORDER BY name").all();
    return json(categories.results);
  }
  if (path === "/admin/books" && request.method === "POST") {
    const data = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!data) return error("Envie um corpo JSON válido.", 400);
    const checked = validateBook(data);
    if (checked.error) return error(checked.error, 400);
    const id = text(data.id, 80) || `LV-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) return error("Identificador de livro inválido.", 400);
    const book = checked.value!;
    const category = book.category
      ? await db.prepare("SELECT id FROM categories WHERE name = ? OR slug = ?")
          .bind(book.category, book.category).first<{ id: number }>()
      : null;
    if (book.category && !category) return error("Escolha uma categoria existente.", 400);
    const existing = await db.prepare("SELECT id FROM books WHERE id = ?").bind(id).first();
    if (book.availability === "available" &&
        await db.prepare(`SELECT id FROM reservations WHERE book_id = ? AND status IN (${ACTIVE_RESERVATIONS})`)
          .bind(id).first()) {
      return error("Cancele ou rejeite a reserva ativa antes de liberar o livro.", 409);
    }
    await db.prepare(
      `INSERT INTO books
        (id, title, author, publisher, publication_year, description, price, book_condition,
         category_id, cover_image, availability, featured, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         title=excluded.title, author=excluded.author, publisher=excluded.publisher,
         publication_year=excluded.publication_year, description=excluded.description,
         price=excluded.price, book_condition=excluded.book_condition, category_id=excluded.category_id,
         cover_image=excluded.cover_image, availability=excluded.availability,
         featured=excluded.featured, updated_at=excluded.updated_at`,
    ).bind(
      id, book.title, book.author, book.publisher, book.year, book.description, book.price,
      book.condition, category?.id ?? null, book.cover, book.availability, Number(book.featured), new Date().toISOString(),
    ).run();
    return json({ ...book, id, created: !existing }, existing ? 200 : 201);
  }

  const bookMatch = path.match(/^\/admin\/books\/([A-Za-z0-9_-]{1,80})$/);
  if (bookMatch && request.method === "PUT") {
    const data = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!data) return error("Envie um corpo JSON válido.", 400);
    const checked = validateBook(data);
    if (checked.error) return error(checked.error, 400);
    const book = checked.value!;
    const id = bookMatch[1];
    const existing = await db.prepare("SELECT id FROM books WHERE id = ?").bind(id).first();
    if (!existing) return error("Livro não encontrado.", 404);
    const category = book.category
      ? await db.prepare("SELECT id FROM categories WHERE name = ? OR slug = ?")
          .bind(book.category, book.category).first<{ id: number }>()
      : null;
    if (book.category && !category) return error("Escolha uma categoria existente.", 400);
    const active = await db.prepare(
      `SELECT id FROM reservations WHERE book_id = ? AND status IN (${ACTIVE_RESERVATIONS})`,
    ).bind(id).first();
    if (active && book.availability !== "reserved") {
      return error("Cancele ou conclua a reserva antes de alterar a disponibilidade.", 409);
    }
    await db.prepare(
      `UPDATE books SET title=?, author=?, publisher=?, publication_year=?, description=?, price=?,
       book_condition=?, category_id=?, cover_image=?, availability=?, featured=?, updated_at=? WHERE id=?`,
    ).bind(
      book.title, book.author, book.publisher, book.year, book.description, book.price, book.condition,
      category?.id ?? null, book.cover, book.availability, Number(book.featured), new Date().toISOString(), id,
    ).run();
    return json({ ...book, id });
  }
  if (bookMatch && request.method === "DELETE") {
    try {
      const result = await db.prepare("DELETE FROM books WHERE id = ?").bind(bookMatch[1]).run();
      return result.meta.changes ? json({ ok: true }) : error("Livro não encontrado.", 404);
    } catch (cause) {
      if (String(cause).toLowerCase().includes("foreign key")) {
        return error("Este livro possui histórico de reservas e não pode ser excluído.", 409);
      }
      throw cause;
    }
  }

  if (path === "/admin/reservations" && request.method === "GET") {
    const result = await db.prepare(
      `SELECT id, book_id, book_title, customer_name, customer_contact, status, created_at, expires_at
       FROM reservations ORDER BY created_at DESC LIMIT 250`,
    ).all();
    return json(result.results);
  }
  const reservationMatch = path.match(/^\/admin\/reservations\/([0-9a-f-]{36})$/i);
  if (reservationMatch && request.method === "PATCH") {
    const data = await request.json().catch(() => null) as Record<string, unknown> | null;
    const status = data?.status;
    const reservation = await db.prepare(
      "SELECT id, book_id, status FROM reservations WHERE id = ?",
    ).bind(reservationMatch[1]).first<{ id: string; book_id: string; status: string }>();
    if (!reservation) return error("Reserva não encontrada.", 404);
    const transitions: Record<string, string[]> = {
      pending: ["approved", "rejected", "cancelled"],
      approved: ["completed", "cancelled"],
    };
    if (typeof status !== "string" || !transitions[reservation.status]?.includes(status)) {
      return error("Transição de status inválida.", 409);
    }
    const timestamp = new Date().toISOString();
    const bookStatus = status === "completed" ? "sold" : ["rejected", "cancelled"].includes(status) ? "available" : "reserved";
    const results = await db.batch([
      db.prepare("UPDATE reservations SET status=?, updated_at=? WHERE id=? AND status=?")
        .bind(status, timestamp, reservation.id, reservation.status),
      db.prepare(
        `UPDATE books SET availability=?, updated_at=? WHERE id=?
         AND (? != 'available' OR NOT EXISTS (
           SELECT 1 FROM reservations WHERE book_id=? AND id != ? AND status IN (${ACTIVE_RESERVATIONS})
         ))`,
      ).bind(bookStatus, timestamp, reservation.book_id, bookStatus, reservation.book_id, reservation.id),
    ]);
    if (results[0].meta.changes !== 1) return error("A reserva foi atualizada por outra pessoa.", 409);
    return json({ id: reservation.id, status });
  }

  if (path === "/admin/wishlist" && request.method === "GET") {
    const result = await db.prepare(
      `SELECT id, book_id, desired_title, desired_author, customer_name, customer_contact,
       comments, status, created_at FROM wishlist_entries ORDER BY created_at DESC LIMIT 250`,
    ).all();
    return json(result.results);
  }
  const wishMatch = path.match(/^\/admin\/wishlist\/([0-9a-f-]{36})$/i);
  if (wishMatch && request.method === "PATCH") {
    const data = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!["pending", "fulfilled", "unavailable"].includes(String(data?.status))) {
      return error("Status de lista de desejos inválido.", 400);
    }
    const result = await db.prepare(
      "UPDATE wishlist_entries SET status=?, updated_at=? WHERE id=?",
    ).bind(data!.status, new Date().toISOString(), wishMatch[1]).run();
    return result.meta.changes ? json({ id: wishMatch[1], status: data!.status }) : error("Pedido não encontrado.", 404);
  }
  if (wishMatch && request.method === "DELETE") {
    const result = await db.prepare("DELETE FROM wishlist_entries WHERE id = ?").bind(wishMatch[1]).run();
    return result.meta.changes ? json({ ok: true }) : error("Pedido não encontrado.", 404);
  }
  return error("Rota administrativa não encontrada.", 404);
}

export async function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!path.startsWith("/api/")) return error("Rota não encontrada.", 404);
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }
  if (path.startsWith("/api/admin/")) {
    return adminRequest(request, env, path.slice(4));
  }
  if (request.method === "GET" && path === "/api/books") {
    await expireReservations(env.DB);
    return getBooks(request, env.DB);
  }
  if (request.method === "GET" && path === "/api/categories") {
    const categories = await env.DB.prepare("SELECT id, name, slug FROM categories ORDER BY name").all();
    return json(categories.results);
  }
  if (request.method === "GET" && path.startsWith("/api/books/")) {
    await expireReservations(env.DB);
    const id = decodeURIComponent(path.slice("/api/books/".length));
    const book = await env.DB.prepare(
      `SELECT ${BOOK_FIELDS} FROM books b LEFT JOIN categories c ON c.id=b.category_id WHERE b.id=?`,
    ).bind(id).first<BookRow>();
    return book ? json(recordBook(book)) : error("Livro não encontrado.", 404);
  }
  if (request.method === "POST" && path === "/api/reservations") {
    return createReservation(request, env);
  }
  const publicReservationMatch = path.match(/^\/api\/reservations\/([0-9a-f-]{36})$/i);
  if (request.method === "GET" && publicReservationMatch) {
    return publicReservation(publicReservationMatch[1], env.DB);
  }
  if (request.method === "POST" && path === "/api/wishlist") {
    return createWishlist(request, env);
  }
  return error("Rota não encontrada.", 404);
}

export const onRequest: PagesFunction<Env> = async ({ request, env }) => {
  try {
    const response = await handleRequest(request, env);
    return withCors(response, request, env);
  } catch (cause) {
    console.error("API request failed", cause);
    return withCors(error("Erro interno ao processar a solicitação.", 500), request, env);
  }
};
