/**
 * Volopay Voice team server (Cloudflare Worker + D1).
 *
 * - /v1/*        used by the desktop app: join with an invite, fetch team config,
 *                and OpenAI-style proxies to Groq that hold the key and log usage.
 * - /admin       the admin dashboard (single page), /admin/api/* its JSON API.
 * - /join/:code  landing page for an invite link.
 */
import { ADMIN_HTML } from "./admin";
import { joinPage } from "./join";

export interface Env {
  DB: D1Database;
  GROQ_API_KEY: string;
  ADMIN_PASSWORD: string;
}

const GROQ = "https://api.groq.com/openai/v1";
const STT_MODEL = "whisper-large-v3-turbo";
const LLM_MODELS = ["openai/gpt-oss-20b", "openai/gpt-oss-120b"];
const DEFAULT_LLM = "openai/gpt-oss-20b";
// Groq list prices used for the cost estimate on the dashboard (USD).
const PRICE = { sttPerHour: 0.04, llmIn: 0.075 / 1e6, llmOut: 0.3 / 1e6 };
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

type User = { id: string; name: string; email: string; revoked: number };

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    try {
      if (path === "/") return Response.redirect(`${url.origin}/admin`, 302);
      if (path === "/admin" && req.method === "GET") return html(ADMIN_HTML);
      if (path.startsWith("/admin/api/")) return await admin(req, env, path.slice("/admin/api".length), url);
      if (path.startsWith("/join/") && req.method === "GET") return html(joinPage(url.origin, path.slice(6)));
      if (path === "/v1/join" && req.method === "POST") return await join(req, env);
      if (path.startsWith("/v1/")) {
        const user = await authUser(req, env);
        if (!user) return json({ error: "Not signed in, or access was removed" }, 401);
        if (path === "/v1/config" && req.method === "GET") return await config(env);
        if (path === "/v1/audio/transcriptions" && req.method === "POST") return await transcribe(req, env, user);
        if (path === "/v1/chat/completions" && req.method === "POST") return await chat(req, env, user);
      }
      return json({ error: "Not found" }, 404);
    } catch (e) {
      console.error(e);
      return json({ error: "Server error" }, 500);
    }
  },
};

// ---------------- helpers ----------------

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function html(body: string): Response {
  return new Response(body, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-frame-options": "DENY",
      "content-security-policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'",
    },
  });
}

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomToken(bytes = 32): string {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function inviteCode(): string {
  // No 0/O/1/I to keep codes readable.
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const a = crypto.getRandomValues(new Uint8Array(8));
  const s = [...a].map((b) => alphabet[b % alphabet.length]).join("");
  return `VV-${s.slice(0, 4)}-${s.slice(4)}`;
}

async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < ha.length; i++) diff |= ha.charCodeAt(i) ^ hb.charCodeAt(i);
  return diff === 0 && a.length > 0;
}

function bearer(req: Request): string | null {
  const h = req.headers.get("authorization") || "";
  return h.startsWith("Bearer ") ? h.slice(7).trim() : null;
}

async function authUser(req: Request, env: Env): Promise<User | null> {
  const token = bearer(req);
  if (!token) return null;
  const hash = await sha256(token);
  const user = await env.DB.prepare("SELECT id, name, email, revoked FROM users WHERE token_hash = ?")
    .bind(hash)
    .first<User>();
  if (!user || user.revoked) return null;
  const version = req.headers.get("x-app-version");
  await env.DB.prepare("UPDATE users SET last_seen = ?, version = COALESCE(?, version) WHERE id = ?")
    .bind(Date.now(), version, user.id)
    .run();
  return user;
}

async function upstream(url: string, init: RequestInit): Promise<Response | null> {
  try {
    return await fetch(url, init);
  } catch (e) {
    console.error("upstream failed", e);
    return null;
  }
}

function words(text: string): number {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}

// ---------------- app endpoints ----------------

async function join(req: Request, env: Env): Promise<Response> {
  const body = (await req.json().catch(() => ({}))) as { code?: string; device?: string; os?: string; version?: string };
  const code = (body.code || "").trim().toUpperCase();
  if (!code) return json({ error: "Missing invite code" }, 400);
  const user = await env.DB.prepare("SELECT id, name, revoked FROM users WHERE invite_code = ?").bind(code).first<User>();
  if (!user || user.revoked) return json({ error: "This invite is not valid. Ask your admin for a new one." }, 404);
  const token = randomToken();
  await env.DB.prepare(
    "UPDATE users SET token_hash = ?, joined_at = ?, last_seen = ?, device = ?, os = ?, version = ? WHERE id = ?",
  )
    .bind(await sha256(token), Date.now(), Date.now(), (body.device || "").slice(0, 80), (body.os || "").slice(0, 20), (body.version || "").slice(0, 20), user.id)
    .run();
  return json({ token, name: user.name });
}

async function config(env: Env): Promise<Response> {
  const [dict, snippets, modes, model] = await Promise.all([
    env.DB.prepare("SELECT word, sounds_like FROM dictionary ORDER BY word").all<{ word: string; sounds_like: string }>(),
    env.DB.prepare("SELECT trigger, text FROM snippets ORDER BY trigger").all<{ trigger: string; text: string }>(),
    env.DB.prepare("SELECT value FROM config WHERE key = 'modes'").first<{ value: string }>(),
    env.DB.prepare("SELECT value FROM config WHERE key = 'llm_model'").first<{ value: string }>(),
  ]);
  return json({
    dictionary: dict.results.map((d) => ({ word: d.word, sounds_like: JSON.parse(d.sounds_like || "[]") })),
    snippets: snippets.results,
    modes: modes ? JSON.parse(modes.value) : [],
    llm_model: model?.value ?? null,
  });
}

async function transcribe(req: Request, env: Env, user: User): Promise<Response> {
  const started = Date.now();
  const form = await req.formData();
  const file = form.get("file") as unknown;
  if (!file || typeof file === "string" || typeof (file as Blob).arrayBuffer !== "function") return json({ error: "Missing audio" }, 400);
  const audio = file as File;
  if (audio.size > MAX_AUDIO_BYTES) return json({ error: "Recording is too long" }, 413);

  const out = new FormData();
  out.set("file", audio, "audio.wav");
  out.set("model", STT_MODEL);
  out.set("response_format", "json");
  out.set("temperature", "0");
  for (const k of ["prompt", "language"]) {
    const v = form.get(k);
    if (typeof v === "string" && v) out.set(k, v.slice(0, 1000));
  }
  const res = await upstream(`${GROQ}/audio/transcriptions`, {
    method: "POST",
    headers: { authorization: `Bearer ${env.GROQ_API_KEY}` },
    body: out,
  });
  if (!res) return json({ error: "Speech service is unreachable. Try again." }, 502);
  const data = (await res.json().catch(() => ({}))) as { text?: string };
  if (res.ok) {
    // 16 kHz, 16-bit mono WAV from the app: 32,000 bytes per second after a 44-byte header.
    const seconds = Math.max(0, (audio.size - 44) / 32000);
    await env.DB.prepare("INSERT INTO usage (user_id, at, kind, audio_seconds, words, ms) VALUES (?, ?, 'stt', ?, ?, ?)")
      .bind(user.id, Date.now(), seconds, words(data.text || ""), Date.now() - started)
      .run();
  }
  return json(data, res.status);
}

async function chat(req: Request, env: Env, user: User): Promise<Response> {
  const started = Date.now();
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || !Array.isArray(body.messages)) return json({ error: "Bad request" }, 400);
  const model = LLM_MODELS.includes(String(body.model)) ? String(body.model) : DEFAULT_LLM;
  const res = await upstream(`${GROQ}/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${env.GROQ_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      model,
      messages: body.messages,
      temperature: typeof body.temperature === "number" ? body.temperature : 0.2,
      max_completion_tokens: Math.min(Number(body.max_completion_tokens) || 2048, 4096),
      reasoning_effort: "low",
      include_reasoning: false,
    }),
  });
  if (!res) return json({ error: "Cleanup service is unreachable. Try again." }, 502);
  const data = (await res.json().catch(() => ({}))) as { usage?: { prompt_tokens?: number; completion_tokens?: number } };
  if (res.ok) {
    await env.DB.prepare("INSERT INTO usage (user_id, at, kind, tokens_in, tokens_out, ms) VALUES (?, ?, 'llm', ?, ?, ?)")
      .bind(user.id, Date.now(), data.usage?.prompt_tokens ?? 0, data.usage?.completion_tokens ?? 0, Date.now() - started)
      .run();
  }
  return json(data, res.status);
}

// ---------------- admin API ----------------

async function admin(req: Request, env: Env, path: string, url: URL): Promise<Response> {
  if (!env.ADMIN_PASSWORD) return json({ error: "ADMIN_PASSWORD is not set on the server" }, 500);
  const token = bearer(req);
  if (!token || !(await timingSafeEqual(token, env.ADMIN_PASSWORD))) return json({ error: "Wrong password" }, 401);
  const m = req.method;
  const body = m === "POST" || m === "PUT" ? ((await req.json().catch(() => ({}))) as Record<string, any>) : {};

  if (path === "/overview" && m === "GET") return json(await overview(env, url.origin));

  if (path === "/users" && m === "POST") {
    const name = String(body.name || "").trim().slice(0, 80);
    const email = String(body.email || "").trim().toLowerCase().slice(0, 120);
    if (!name || !email.includes("@")) return json({ error: "Name and a valid email are needed" }, 400);
    const id = randomToken(8);
    const code = inviteCode();
    await env.DB.prepare("INSERT INTO users (id, name, email, invite_code, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(id, name, email, code, Date.now())
      .run();
    return json({ id, invite_link: `${url.origin}/join/${code}` });
  }
  let match = path.match(/^\/users\/([a-f0-9]+)\/(revoke|reinvite|restore)$/);
  if (match && m === "POST") {
    const [, id, action] = match;
    if (action === "revoke") {
      await env.DB.prepare("UPDATE users SET revoked = 1, token_hash = NULL WHERE id = ?").bind(id).run();
      return json({ ok: true });
    }
    if (action === "restore") {
      await env.DB.prepare("UPDATE users SET revoked = 0 WHERE id = ?").bind(id).run();
      return json({ ok: true });
    }
    const code = inviteCode();
    await env.DB.prepare("UPDATE users SET invite_code = ?, token_hash = NULL, revoked = 0 WHERE id = ?").bind(code, id).run();
    return json({ invite_link: `${url.origin}/join/${code}` });
  }
  match = path.match(/^\/users\/([a-f0-9]+)$/);
  if (match && m === "DELETE") {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM usage WHERE user_id = ?").bind(match[1]),
      env.DB.prepare("DELETE FROM users WHERE id = ?").bind(match[1]),
    ]);
    return json({ ok: true });
  }

  if (path === "/dictionary" && m === "POST") {
    const word = String(body.word || "").trim().slice(0, 80);
    if (!word) return json({ error: "Word is needed" }, 400);
    const sounds = Array.isArray(body.sounds_like) ? body.sounds_like.map((s: unknown) => String(s).trim()).filter(Boolean).slice(0, 10) : [];
    await env.DB.prepare("INSERT OR REPLACE INTO dictionary (word, sounds_like, created_at) VALUES (?, ?, ?)")
      .bind(word, JSON.stringify(sounds), Date.now())
      .run();
    return json({ ok: true });
  }
  if (path === "/dictionary" && m === "DELETE") {
    await env.DB.prepare("DELETE FROM dictionary WHERE word = ?").bind(url.searchParams.get("word") || "").run();
    return json({ ok: true });
  }
  if (path === "/snippets" && m === "POST") {
    const trigger = String(body.trigger || "").trim().slice(0, 80);
    const text = String(body.text || "").slice(0, 4000);
    if (!trigger || !text) return json({ error: "Trigger and text are needed" }, 400);
    await env.DB.prepare("INSERT OR REPLACE INTO snippets (trigger, text, created_at) VALUES (?, ?, ?)").bind(trigger, text, Date.now()).run();
    return json({ ok: true });
  }
  if (path === "/snippets" && m === "DELETE") {
    await env.DB.prepare("DELETE FROM snippets WHERE trigger = ?").bind(url.searchParams.get("trigger") || "").run();
    return json({ ok: true });
  }
  if (path === "/config" && m === "GET") return await config(env);
  if (path === "/modes" && m === "PUT") {
    if (!Array.isArray(body.modes)) return json({ error: "modes must be a list" }, 400);
    const modes = body.modes.slice(0, 20).map((x: any) => ({
      name: String(x.name || "").slice(0, 40),
      match_apps: Array.isArray(x.match_apps) ? x.match_apps.map(String).slice(0, 20) : [],
      style: String(x.style || "").slice(0, 1000),
    }));
    await env.DB.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('modes', ?)").bind(JSON.stringify(modes)).run();
    return json({ ok: true });
  }
  return json({ error: "Not found" }, 404);
}

async function overview(env: Env, origin: string) {
  const now = Date.now();
  const weekAgo = now - 7 * 864e5;
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime();

  const users = await env.DB.prepare(
    `SELECT u.id, u.name, u.email, u.invite_code, u.os, u.version, u.device, u.joined_at, u.last_seen, u.revoked,
       (SELECT COUNT(*) FROM usage x WHERE x.user_id = u.id AND x.kind = 'stt' AND x.at >= ?) AS dictations_7d,
       (SELECT COALESCE(SUM(words), 0) FROM usage x WHERE x.user_id = u.id AND x.kind = 'stt' AND x.at >= ?) AS words_month
     FROM users u ORDER BY u.created_at`,
  )
    .bind(weekAgo, monthStart)
    .all();

  const month = await env.DB.prepare(
    `SELECT COALESCE(SUM(audio_seconds),0) AS secs, COALESCE(SUM(tokens_in),0) AS tin, COALESCE(SUM(tokens_out),0) AS tout,
            COALESCE(SUM(words),0) AS words, COALESCE(SUM(CASE WHEN kind='stt' THEN 1 ELSE 0 END),0) AS dictations
     FROM usage WHERE at >= ?`,
  )
    .bind(monthStart)
    .first<{ secs: number; tin: number; tout: number; words: number; dictations: number }>();

  const latency = await env.DB.prepare("SELECT ms FROM usage WHERE kind = 'stt' AND at >= ? ORDER BY ms").bind(weekAgo).all<{ ms: number }>();
  const ms = latency.results.map((r) => r.ms);
  const median = ms.length ? ms[Math.floor(ms.length / 2)] : null;

  const m = month ?? { secs: 0, tin: 0, tout: 0, words: 0, dictations: 0 };
  const cost = (m.secs / 3600) * PRICE.sttPerHour + m.tin * PRICE.llmIn + m.tout * PRICE.llmOut;
  const list = users.results as any[];
  return {
    people_total: list.filter((u) => !u.revoked).length,
    people_active_7d: list.filter((u) => !u.revoked && u.last_seen && u.last_seen >= weekAgo && u.dictations_7d > 0).length,
    people_joined: list.filter((u) => !u.revoked && u.joined_at).length,
    words_month: m.words,
    dictations_month: m.dictations,
    audio_minutes_month: Math.round(m.secs / 6) / 10,
    cost_month_usd: Math.round(cost * 100) / 100,
    median_stt_ms_7d: median,
    users: list.map((u) => ({
      ...u,
      invite_link: u.invite_code && !u.joined_at ? `${origin}/join/${u.invite_code}` : null,
      invite_code: undefined,
    })),
  };
}
