import { applyRateLimit, handleRequest } from "../api/[[path]].ts";

interface DatabaseResult<T = unknown> {
  results: T[];
  success: boolean;
  meta: { changes: number };
}

interface Statement {
  bind(...values: unknown[]): Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<DatabaseResult<T>>;
  run(): Promise<DatabaseResult>;
}

interface Database {
  prepare(query: string): Statement;
  batch(statements: Statement[]): Promise<DatabaseResult[]>;
}

interface Env {
  DB: Database;
  ADMIN_TOKEN?: string;
  ADMIN_PASSWORD?: string;
  ADMIN_SESSION_SECRET?: string;
}

interface Context {
  request: Request;
  env: Env;
  next(): Promise<Response>;
}

interface SessionClaims {
  id: string;
  csrf: string;
  expires: number;
}

const SESSION_COOKIE = "ol_admin_session";
const SESSION_SECONDS = 8 * 60 * 60;
const encoder = new TextEncoder();

function json(data: unknown, status = 200, headers?: HeadersInit): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Content-Type", "application/json; charset=utf-8");
  responseHeaders.set("Cache-Control", "no-store");
  responseHeaders.set("X-Content-Type-Options", "nosniff");
  responseHeaders.set("Referrer-Policy", "strict-origin-when-cross-origin");
  responseHeaders.set("X-Frame-Options", "DENY");
  responseHeaders.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  return new Response(JSON.stringify(data), { status, headers: responseHeaders });
}

function failure(message: string, status: number): Response {
  return json({ error: message }, status);
}

function base64UrlEncode(value: string): string {
  return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(value: string): string | null {
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/");
    return atob(padded + "=".repeat((4 - padded.length % 4) % 4));
  } catch {
    return null;
  }
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

async function digest(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}

async function constantTimeEqual(left: string, right: string): Promise<boolean> {
  const [a, b] = await Promise.all([digest(left), digest(right)]);
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a[index] ^ b[index];
  return difference === 0;
}

async function sign(value: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));
  return base64UrlEncode(String.fromCharCode(...signature));
}

function configured(env: Env): boolean {
  return Boolean(
    env.ADMIN_TOKEN &&
    env.ADMIN_PASSWORD && env.ADMIN_PASSWORD.length >= 12 && env.ADMIN_PASSWORD.length <= 256 &&
    env.ADMIN_SESSION_SECRET && env.ADMIN_SESSION_SECRET.length >= 32
  );
}

function sameOrigin(request: Request): boolean {
  return request.headers.get("Origin") === new URL(request.url).origin;
}

function cookieValue(request: Request): string | null {
  const cookie = request.headers.get("Cookie");
  if (!cookie) return null;
  for (const part of cookie.split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name === SESSION_COOKIE) return value.join("=");
  }
  return null;
}

async function sessionFor(request: Request, env: Env): Promise<SessionClaims | null> {
  if (!configured(env)) return null;
  const token = cookieValue(request);
  if (!token) return null;
  const separator = token.lastIndexOf(".");
  if (separator <= 0) return null;
  const payload = token.slice(0, separator);
  const suppliedSignature = token.slice(separator + 1);
  const claimsText = base64UrlDecode(payload);
  if (!claimsText) return null;

  let claims: SessionClaims;
  try {
    const parsed: unknown = JSON.parse(claimsText);
    if (
      !parsed || typeof parsed !== "object" ||
      typeof (parsed as SessionClaims).id !== "string" ||
      typeof (parsed as SessionClaims).csrf !== "string" ||
      typeof (parsed as SessionClaims).expires !== "number"
    ) return null;
    claims = parsed as SessionClaims;
  } catch {
    return null;
  }

  if (claims.expires <= Math.floor(Date.now() / 1000)) return null;
  const expectedSignature = await sign(payload, env.ADMIN_SESSION_SECRET!);
  if (!await constantTimeEqual(suppliedSignature, expectedSignature)) return null;
  const sessionHash = toHex(await digest(claims.id));
  const saved = await env.DB.prepare(
    "SELECT id_hash FROM admin_sessions WHERE id_hash = ? AND expires_at > ?",
  ).bind(sessionHash, new Date().toISOString()).first();
  return saved ? claims : null;
}

function sessionCookie(value: string, request: Request, maxAge: number): string {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${value}; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

async function boundedBody(request: Request): Promise<ArrayBuffer | null> {
  const declaredLength = Number(request.headers.get("Content-Length") || 0);
  if (declaredLength > 16_384) return null;
  if (!request.body) return new ArrayBuffer(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 16_384) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new ArrayBuffer(length);
  const bytes = new Uint8Array(body);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

async function readJson(request: Request): Promise<Record<string, unknown> | null | Response> {
  const body = await boundedBody(request);
  if (!body) return failure("O conteúdo excede o limite permitido.", 413);
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(body));
    return value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

async function login(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return failure("Método não permitido.", 405);
  if (!sameOrigin(request)) return failure("Origem não permitida.", 403);
  if (!configured(env)) return failure("A autenticação administrativa não está configurada.", 503);
  if (!await applyRateLimit(request, env.DB, "admin-login", 5)) {
    return failure("Muitas tentativas de acesso. Aguarde um minuto.", 429);
  }

  const data = await readJson(request);
  if (data instanceof Response) return data;
  if (!data || typeof data.password !== "string" || data.password.length > 256) {
    return failure("Informe uma senha válida.", 400);
  }
  if (!await constantTimeEqual(data.password, env.ADMIN_PASSWORD!)) {
    return failure("E-mail ou senha incorretos.", 401);
  }

  const id = crypto.randomUUID();
  const csrf = crypto.randomUUID() + crypto.randomUUID();
  const expires = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
  const claims: SessionClaims = { id, csrf, expires };
  const payload = base64UrlEncode(JSON.stringify(claims));
  const token = `${payload}.${await sign(payload, env.ADMIN_SESSION_SECRET!)}`;
  const expiresAt = new Date(expires * 1000).toISOString();
  const idHash = toHex(await digest(id));
  await env.DB.prepare("DELETE FROM admin_sessions WHERE expires_at <= ?").bind(new Date().toISOString()).run();
  await env.DB.prepare(
    "INSERT INTO admin_sessions (id_hash, expires_at) VALUES (?, ?)",
  ).bind(idHash, expiresAt).run();
  return json({ csrf }, 200, { "Set-Cookie": sessionCookie(token, request, SESSION_SECONDS) });
}

async function logout(request: Request, env: Env, claims: SessionClaims): Promise<Response> {
  if (request.method !== "POST") return failure("Método não permitido.", 405);
  if (!sameOrigin(request)) return failure("Origem não permitida.", 403);
  const supplied = request.headers.get("X-CSRF-Token") || "";
  if (!await constantTimeEqual(supplied, claims.csrf)) return failure("Token de segurança inválido.", 403);
  const idHash = toHex(await digest(claims.id));
  await env.DB.prepare("DELETE FROM admin_sessions WHERE id_hash = ?").bind(idHash).run();
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", request, 0) });
}

async function adminApi(request: Request, env: Env, claims: SessionClaims, path: string): Promise<Response> {
  if (!env.ADMIN_TOKEN) return failure("A API administrativa não está configurada.", 503);
  const changesState = !["GET", "HEAD"].includes(request.method);
  if (changesState) {
    if (!sameOrigin(request)) return failure("Origem não permitida.", 403);
    const supplied = request.headers.get("X-CSRF-Token") || "";
    if (!await constantTimeEqual(supplied, claims.csrf)) return failure("Token de segurança inválido.", 403);
  }

  const body = changesState ? await boundedBody(request) : undefined;
  if (body === null) return failure("O conteúdo excede o limite permitido.", 413);
  const url = new URL(request.url);
  const apiUrl = new URL(`/api/admin/${path}`, url.origin);
  apiUrl.search = url.search;
  const apiHeaders = new Headers(request.headers);
  apiHeaders.delete("Cookie");
  apiHeaders.delete("X-CSRF-Token");
  apiHeaders.set("Authorization", `Bearer ${env.ADMIN_TOKEN}`);
  const apiRequest = new Request(apiUrl, {
    method: request.method,
    headers: apiHeaders,
    body,
  });
  const response = await handleRequest(apiRequest, env);
  const responseHeaders = new Headers(response.headers);
  responseHeaders.set("Cache-Control", "no-store");
  responseHeaders.set("X-Content-Type-Options", "nosniff");
  responseHeaders.set("Referrer-Policy", "strict-origin-when-cross-origin");
  responseHeaders.set("X-Frame-Options", "DENY");
  responseHeaders.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  return new Response(response.body, { status:response.status, headers:responseHeaders });
}

export const onRequest = async ({ request, env, next }: Context): Promise<Response> => {
  try {
    const path = new URL(request.url).pathname;
    if (path === "/admin/session" && request.method === "POST") return await login(request, env);
    if (path === "/admin/session" && request.method === "GET") {
      if (!configured(env)) return failure("A autenticação administrativa não está configurada.", 503);
      const claims = await sessionFor(request, env);
      return claims ? json({ csrf: claims.csrf }) : failure("Não autenticado.", 401);
    }

    if (path === "/admin/logout") {
      const claims = await sessionFor(request, env);
      return claims ? await logout(request, env, claims) : failure("Não autenticado.", 401);
    }

    if (path.startsWith("/admin/api/")) {
      const claims = await sessionFor(request, env);
      if (!claims) return failure("Não autenticado.", 401);
      return await adminApi(request, env, claims, path.slice("/admin/api/".length));
    }

    if (path === "/admin/") {
      const claims = await sessionFor(request, env);
      if (!claims) return Response.redirect(new URL("/admin/login", request.url).toString(), 302);
    } else if (path === "/admin/login" && await sessionFor(request, env)) {
      return Response.redirect(new URL("/admin/", request.url).toString(), 302);
    }
    return await next();
  } catch (cause) {
    console.error("Admin request failed", cause);
    return failure("Erro interno ao processar a solicitação.", 500);
  }
};
