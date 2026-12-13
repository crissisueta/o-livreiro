import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

const root = resolve(".");
const wrangler = resolve("node_modules/wrangler/bin/wrangler.js");
const testDirectory = mkdtempSync(join(tmpdir(), "o-livreiro-pages-e2e-"));
const persistenceDirectory = join(testDirectory, "state");
const adminPassword = "local-e2e-admin-password";
const adminToken = "local-e2e-worker-token";
const sessionSecret = "local-e2e-session-secret-at-least-32-chars";
let server: ChildProcess | undefined;
let output = "";
let baseUrl = "";
let ipSequence = 10;

interface ReservationReceipt {
  id: string;
  status: string;
  expires_at: string;
}

interface ReservationRecord {
  id: string;
  book_id: string;
  customer_name: string;
  customer_contact: string;
}

interface WishRecord {
  id: string;
  customer_name: string;
}

function run(command: string, args: string[]): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    let result = "";
    child.stdout.on("data", chunk => { result += chunk; });
    child.stderr.on("data", chunk => { result += chunk; });
    child.once("error", reject);
    child.once("exit", code => {
      if (code === 0) resolvePromise();
      else reject(new Error(`${command} exited with ${code}\n${result}`));
    });
  });
}

function clientIp(): string {
  ipSequence += 1;
  return `198.51.100.${ipSequence}`;
}

async function call(
  path: string,
  method = "GET",
  body?: unknown,
  options: { cookie?: string; csrf?: string; origin?: string; ip?: string } = {},
): Promise<Response> {
  const headers = new Headers();
  if (body !== undefined) headers.set("Content-Type", "application/json");
  if (options.cookie) headers.set("Cookie", options.cookie);
  if (options.csrf) headers.set("X-CSRF-Token", options.csrf);
  if (options.origin) headers.set("Origin", options.origin);
  if (options.ip) headers.set("CF-Connecting-IP", options.ip);
  return fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
}

async function json<T>(response: Response): Promise<T> {
  return response.json() as Promise<T>;
}

async function startServer(): Promise<void> {
  await run(process.execPath, [
    wrangler, "d1", "migrations", "apply", "o-livreiro",
    "--local", "--persist-to", persistenceDirectory, "--force",
  ]);
  const port = await findAvailablePort();
  server = spawn(process.execPath, [
    wrangler, "pages", "dev", "docs",
    "--ip", "127.0.0.1",
    "--port", String(port),
    "--persist-to", persistenceDirectory,
    "--binding", `ADMIN_TOKEN=${adminToken}`,
    "--binding", `ADMIN_PASSWORD=${adminPassword}`,
    "--binding", `ADMIN_SESSION_SECRET=${sessionSecret}`,
    "--show-interactive-dev-session=false",
    "--log-level", "error",
  ], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout?.on("data", chunk => { output += chunk; });
  server.stderr?.on("data", chunk => { output += chunk; });
  baseUrl = `http://127.0.0.1:${port}`;

  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`Local Pages exited early.\n${output}`);
    try {
      const response = await fetch(`${baseUrl}/api/categories`);
      if (response.ok) return;
    } catch {
      // Wait until Wrangler has bound the local server.
    }
    await delay(250);
  }
  throw new Error(`Local Pages did not become ready.\n${output}`);
}

async function findAvailablePort(): Promise<number> {
  const { createServer } = await import("node:net");
  const reservation = createServer();
  await new Promise<void>((resolvePromise, reject) => {
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", () => resolvePromise());
  });
  const address = reservation.address();
  if (!address || typeof address === "string") throw new Error("Could not allocate a local port.");
  await new Promise<void>((resolvePromise, reject) => {
    reservation.close(error => error ? reject(error) : resolvePromise());
  });
  return address.port;
}

test("local Pages admin and reservation lifecycle integration", { timeout: 120_000 }, async t => {
  t.after(async () => {
    if (server && server.exitCode === null) {
      server.kill("SIGTERM");
      await Promise.race([
        new Promise<void>(resolvePromise => server?.once("exit", () => resolvePromise())),
        delay(5_000),
      ]);
    }
    rmSync(testDirectory, { recursive:true, force:true });
  });

  try {
    await startServer();
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${output}`);
  }

  const origin = baseUrl;
  const rootRedirect = await call("/admin");
  assert.equal(rootRedirect.status, 308);
  assert.equal(rootRedirect.headers.get("location"), "/admin/");
  const adminRoot = await call("/admin/");
  assert.equal(adminRoot.status, 302);
  assert.equal(adminRoot.headers.get("location"), `${baseUrl}/admin/login`);
  const loginPage = await call("/admin/login");
  assert.equal(loginPage.status, 200);
  assert.match(await loginPage.text(), /Painel da Livraria/);

  const unauthenticated = await call("/admin/api/reservations");
  assert.equal(unauthenticated.status, 401);
  assert.equal((await call("/api/wishlist")).status, 404);
  const wrongOrigin = await call("/admin/session", "POST", { password:adminPassword }, {
    origin:"https://attacker.example",
    ip:clientIp(),
  });
  assert.equal(wrongOrigin.status, 403);

  const failedLogin = await call("/admin/session", "POST", { password:"incorrect-password" }, {
    origin,
    ip:clientIp(),
  });
  assert.equal(failedLogin.status, 401);
  const login = await call("/admin/session", "POST", { password:adminPassword }, {
    origin,
    ip:clientIp(),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
  assert.ok(cookie);
  assert.match(login.headers.get("set-cookie") || "", /HttpOnly/);
  assert.match(login.headers.get("set-cookie") || "", /SameSite=Strict/);
  const session = await json<{ csrf: string }>(login);
  assert.equal(typeof session.csrf, "string");

  const sessionCheck = await call("/admin/session", "GET", undefined, { cookie });
  assert.equal(sessionCheck.status, 200);
  assert.equal((await json<{ csrf: string }>(sessionCheck)).csrf, session.csrf);
  const tamperedSession = await call("/admin/session", "GET", undefined, {
    cookie: `${cookie.slice(0, -1)}x`,
  });
  assert.equal(tamperedSession.status, 401);
  const authenticatedAdminRoot = await call("/admin/", "GET", undefined, { cookie });
  assert.equal(authenticatedAdminRoot.status, 200);
  assert.match(await authenticatedAdminRoot.text(), /Gestão — O Livreiro/);
  const noCsrf = await call("/admin/api/books", "POST", {
    title:"Rejected without CSRF", author:"Test", price:1, condition:"Bom",
  }, { cookie, origin });
  assert.equal(noCsrf.status, 403);

  const csrf = session.csrf as string;
  const adminOptions = { cookie, csrf, origin };

  const reservation = await call("/api/reservations", "POST", {
    name:"Cliente Teste",
    contact:"11999990001",
    book_id:"LV-001",
  }, { ip:clientIp() });
  assert.equal(reservation.status, 201);
  const receipt = await json<ReservationReceipt>(reservation);
  assert.deepEqual(Object.keys(receipt).sort(), ["expires_at", "id", "status"]);
  const publicLookup = await call(`/api/reservations/${receipt.id}`);
  assert.deepEqual(Object.keys(await json<Record<string, unknown>>(publicLookup)).sort(), ["expires_at", "id", "status"]);

  const duplicate = await call("/api/reservations", "POST", {
    name:"Outra Cliente",
    contact:"11999990002",
    book_id:"LV-001",
  }, { ip:clientIp() });
  assert.equal(duplicate.status, 409);

  const privateReservations = await call("/admin/api/reservations", "GET", undefined, { cookie });
  const firstReservation = (await json<ReservationRecord[]>(privateReservations))
    .find(item => item.id === receipt.id);
  assert.ok(firstReservation);
  assert.equal(firstReservation.customer_name, "Cliente Teste");
  assert.equal(firstReservation.customer_contact, "11999990001");

  const approved = await call(`/admin/api/reservations/${receipt.id}`, "PATCH", { status:"approved" }, adminOptions);
  assert.equal(approved.status, 200);
  const completed = await call(`/admin/api/reservations/${receipt.id}`, "PATCH", { status:"completed" }, adminOptions);
  assert.equal(completed.status, 200);
  const invalidTransition = await call(`/admin/api/reservations/${receipt.id}`, "PATCH", { status:"cancelled" }, adminOptions);
  assert.equal(invalidTransition.status, 409);
  const completedBook = await call("/admin/api/books?availability=sold", "GET", undefined, { cookie });
  assert.ok((await json<{ id: string }[]>(completedBook)).some(book => book.id === "LV-001"));

  const rejectedReservation = await call("/api/reservations", "POST", {
    name:"Cliente Rejeitado",
    contact:"11999990003",
    book_id:"LV-002",
  }, { ip:clientIp() });
  assert.equal(rejectedReservation.status, 201);
  const rejectedId = (await json<ReservationReceipt>(rejectedReservation)).id;
  const rejected = await call(`/admin/api/reservations/${rejectedId}`, "PATCH", { status:"rejected" }, adminOptions);
  assert.equal(rejected.status, 200);
  const availableAfterReject = await call("/admin/api/books?availability=available", "GET", undefined, { cookie });
  assert.ok((await json<{ id: string }[]>(availableAfterReject)).some(book => book.id === "LV-002"));

  const cancelledReservation = await call("/api/reservations", "POST", {
    name:"Cliente Cancelado",
    contact:"11999990004",
    book_id:"LV-003",
  }, { ip:clientIp() });
  assert.equal(cancelledReservation.status, 201);
  const cancelledId = (await json<ReservationReceipt>(cancelledReservation)).id;
  const cancelled = await call(`/admin/api/reservations/${cancelledId}`, "PATCH", { status:"cancelled" }, adminOptions);
  assert.equal(cancelled.status, 200);

  const concurrentResults = await Promise.all([
    call("/api/reservations", "POST", {
      name:"Concorrente A",
      contact:"11999990005",
      book_id:"LV-004",
    }, { ip:clientIp() }),
    call("/api/reservations", "POST", {
      name:"Concorrente B",
      contact:"11999990006",
      book_id:"LV-004",
    }, { ip:clientIp() }),
  ]);
  assert.deepEqual(concurrentResults.map(result => result.status).sort(), [201, 409]);
  const allReservations = await call("/admin/api/reservations", "GET", undefined, { cookie });
  assert.equal((await json<ReservationRecord[]>(allReservations)).filter(item => item.book_id === "LV-004").length, 1);

  const wishlist = await call("/api/wishlist", "POST", {
    name:"Cliente Wishlist",
    contact:"11999990007",
    title:"Livro de Teste",
    author:"Autora de Teste",
    comments:"Preferência por edição usada",
  }, { ip:clientIp() });
  assert.equal(wishlist.status, 201);
  const wishReceipt = await json<{ id: string; status: string }>(wishlist);
  assert.deepEqual(Object.keys(wishReceipt).sort(), ["id", "status"]);
  assert.equal(JSON.stringify(wishReceipt).includes("Cliente Wishlist"), false);
  const wishlistEntries = await call("/admin/api/wishlist", "GET", undefined, { cookie });
  const wish = (await json<WishRecord[]>(wishlistEntries)).find(item => item.id === wishReceipt.id);
  assert.ok(wish);
  assert.equal(wish.customer_name, "Cliente Wishlist");
  const fulfilled = await call(`/admin/api/wishlist/${wish.id}`, "PATCH", { status:"fulfilled" }, adminOptions);
  assert.equal(fulfilled.status, 200);
  const removedWish = await call(`/admin/api/wishlist/${wish.id}`, "DELETE", undefined, adminOptions);
  assert.equal(removedWish.status, 200);

  const invalidBook = await call("/admin/api/books", "POST", {
    title:"Invalid", author:"Test", price:-1, condition:"Bom", availability:"available",
  }, { cookie, csrf, origin });
  assert.equal(invalidBook.status, 400);
  const oversizedBook = await call("/admin/api/books", "POST", {
    title:"Oversized", author:"Test", price:1, condition:"Bom",
    description:"x".repeat(17_000),
  }, adminOptions);
  assert.equal(oversizedBook.status, 413);
  const newBook = await call("/admin/api/books", "POST", {
    id:"TEST-ADMIN-BOOK",
    title:"Admin E2E Book",
    author:"Test Author",
    publisher:"Test Press",
    year:2020,
    description:"Created by the isolated integration test.",
    price:10,
    condition:"Bom",
    category:"Romance",
    availability:"available",
    featured:false,
  }, adminOptions);
  assert.equal(newBook.status, 201);
  const updatedBook = await call("/admin/api/books/TEST-ADMIN-BOOK", "PUT", {
    title:"Updated Admin E2E Book",
    author:"Test Author",
    publisher:"Test Press",
    year:2021,
    description:"Updated by the isolated integration test.",
    price:12,
    condition:"Excelente",
    category:"Romance",
    availability:"sold",
    featured:true,
  }, adminOptions);
  assert.equal(updatedBook.status, 200);
  const deletedBook = await call("/admin/api/books/TEST-ADMIN-BOOK", "DELETE", undefined, adminOptions);
  assert.equal(deletedBook.status, 200);

  const logout = await call("/admin/logout", "POST", undefined, adminOptions);
  assert.equal(logout.status, 200);
  const revokedSession = await call("/admin/api/reservations", "GET", undefined, { cookie });
  assert.equal(revokedSession.status, 401);

  const loginIp = clientIp();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await call("/admin/session", "POST", { password:"wrong-password" }, { origin, ip:loginIp });
    assert.equal(response.status, 401);
  }
  const limitedLogin = await call("/admin/session", "POST", { password:"wrong-password" }, { origin, ip:loginIp });
  assert.equal(limitedLogin.status, 429);

  const publicBooks = await call("/api/books");
  const publicBody = JSON.stringify(await json<unknown[]>(publicBooks));
  assert.equal(publicBody.includes("Cliente Teste"), false);
  assert.equal(publicBody.includes("11999990001"), false);
});
