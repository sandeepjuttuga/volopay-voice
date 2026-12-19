/** Desktop app API (/v1/*). Devices sign in through the browser and then use a bearer token. */
import { usageThisMonth } from "./api";
import { stats } from "./stats";
import { accountById } from "./auth";
import { Account, Env, FAIR_USE_MINUTES, bearer, countWords, json, sha256, shortCode } from "./util";

const GROQ = "https://api.groq.com/openai/v1";
const STT_MODEL = "whisper-large-v3-turbo";
const LLM_MODELS = ["openai/gpt-oss-20b", "openai/gpt-oss-120b"];
const DEFAULT_LLM = "openai/gpt-oss-20b";
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

export async function v1(req: Request, env: Env, path: string, url: URL): Promise<Response> {
  // ----- browser sign-in for the desktop app (device flow) -----
  if (path === "/connect/start" && req.method === "POST") {
    const b = (await req.json().catch(() => ({}))) as { device?: string; os?: string; version?: string };
    const code = shortCode(8);
    // Clean up old requests while we're here.
    await env.DB.prepare("DELETE FROM connect_requests WHERE created_at < ?").bind(Date.now() - 15 * 60e3).run();
    await env.DB.prepare("INSERT INTO connect_requests (code, device_name, os, version, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(code, String(b.device || "Computer").slice(0, 80), String(b.os || "").slice(0, 20), String(b.version || "").slice(0, 20), Date.now())
      .run();
    return json({ code, url: `${url.origin}/connect/${code}`, expires_in: 600 });
  }
  if (path === "/connect/poll" && req.method === "POST") {
    const b = (await req.json().catch(() => ({}))) as { code?: string };
    const code = String(b.code || "");
    const r = await env.DB.prepare("SELECT account_id, device_token, created_at FROM connect_requests WHERE code = ?").bind(code).first<any>();
    if (!r || r.created_at < Date.now() - 10 * 60e3) return json({ status: "expired" });
    if (!r.account_id || !r.device_token) return json({ status: "pending" });
    await env.DB.prepare("DELETE FROM connect_requests WHERE code = ?").bind(code).run();
    const acct = await accountById(env, r.account_id);
    return json({ status: "approved", token: r.device_token, name: acct?.name, email: acct?.email });
  }

  // ----- everything else needs a device token -----
  const me = await deviceAccount(req, env);
  if (!me) return json({ error: "Signed out. Sign in again in Settings." }, 401);

  if (path === "/config" && req.method === "GET") return json(await config(env, me));
  if (path === "/stats" && req.method === "GET") return json(await stats(env, me.id, Number(url.searchParams.get("tz") ?? 0)));
  if (path === "/audio/transcriptions" && req.method === "POST") return transcribe(req, env, me);
  if (path === "/chat/completions" && req.method === "POST") return chat(req, env, me);
  if (path === "/prefs" && req.method === "POST") {
    // The app's shortcuts and styles, shown read-only on the website.
    const text = await req.text();
    if (text.length > 20000) return json({ error: "Too large" }, 413);
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { return json({ error: "Bad JSON" }, 400); }
    await env.DB.prepare("UPDATE accounts SET prefs = ? WHERE id = ?").bind(JSON.stringify({ ...(parsed as object), at: Date.now() }), me.id).run();
    return json({ ok: true });
  }
  if (path === "/signout" && req.method === "POST") {
    const t = bearer(req);
    if (t) await env.DB.prepare("DELETE FROM devices WHERE token_hash = ?").bind(await sha256(t)).run();
    return json({ ok: true });
  }
  return json({ error: "Not found" }, 404);
}

async function deviceAccount(req: Request, env: Env): Promise<Account | null> {
  const token = bearer(req);
  if (!token) return null;
  const hash = await sha256(token);
  const dev = await env.DB.prepare("SELECT account_id FROM devices WHERE token_hash = ?").bind(hash).first<{ account_id: string }>();
  if (!dev) return null;
  await env.DB.prepare("UPDATE devices SET last_seen = ?, version = COALESCE(?, version) WHERE token_hash = ?")
    .bind(Date.now(), req.headers.get("x-app-version"), hash)
    .run();
  return accountById(env, dev.account_id);
}

async function config(env: Env, me: Account) {
  const owners: [string, string][] = [["acct", me.id]];
  if (me.workspace_id) owners.push(["ws", me.workspace_id]);
  const words: { word: string; sounds_like: string[] }[] = [];
  const snippets: { trigger: string; text: string }[] = [];
  for (const [t, id] of owners) {
    const w = await env.DB.prepare("SELECT word, sounds_like FROM words WHERE owner_type = ? AND owner_id = ?").bind(t, id).all<{ word: string; sounds_like: string }>();
    w.results.forEach((x) => words.push({ word: x.word, sounds_like: JSON.parse(x.sounds_like || "[]") }));
    const s = await env.DB.prepare("SELECT trigger, text FROM snippets WHERE owner_type = ? AND owner_id = ?").bind(t, id).all<{ trigger: string; text: string }>();
    s.results.forEach((x) => snippets.push(x));
  }
  let modes: unknown[] = [];
  let workspace: string | null = null;
  if (me.workspace_id) {
    const ws = await env.DB.prepare("SELECT name, modes FROM workspaces WHERE id = ?").bind(me.workspace_id).first<{ name: string; modes: string }>();
    modes = JSON.parse(ws?.modes || "[]");
    workspace = ws?.name ?? null;
  }
  const usage = await usageThisMonth(env, me.id);
  return {
    account: { name: me.name, email: me.email, workspace },
    dictionary: words,
    snippets,
    modes,
    llm_model: null,
    usage: { minutes: Math.round(usage.secs / 6) / 10, limit_minutes: 0 },
  };
}

async function overLimit(env: Env, me: Account): Promise<boolean> {
  const usage = await usageThisMonth(env, me.id);
  return usage.secs >= FAIR_USE_MINUTES * 60;
}

async function upstream(url: string, init: RequestInit): Promise<Response | null> {
  try {
    return await fetch(url, init);
  } catch (e) {
    console.error("upstream failed", e);
    return null;
  }
}

async function transcribe(req: Request, env: Env, me: Account): Promise<Response> {
  if (await overLimit(env, me)) return json({ error: { message: "You've reached this month's fair-use limit. It resets on the 1st." } }, 429);
  const started = Date.now();
  const form = await req.formData();
  const file = form.get("file") as unknown;
  if (!file || typeof file === "string" || typeof (file as Blob).arrayBuffer !== "function") return json({ error: { message: "Missing audio" } }, 400);
  const audio = file as File;
  if (audio.size > MAX_AUDIO_BYTES) return json({ error: { message: "Recording is too long" } }, 413);

  const out = new FormData();
  out.set("file", audio, "audio.wav");
  out.set("model", STT_MODEL);
  out.set("response_format", "json");
  out.set("temperature", "0");
  for (const k of ["prompt", "language"]) {
    const v = form.get(k);
    if (typeof v === "string" && v) out.set(k, v.slice(0, 1000));
  }
  const res = await upstream(`${GROQ}/audio/transcriptions`, { method: "POST", headers: { authorization: `Bearer ${env.GROQ_API_KEY}` }, body: out });
  if (!res) return json({ error: { message: "Speech service is unreachable. Try again." } }, 502);
  const data = (await res.json().catch(() => ({}))) as { text?: string };
  if (res.ok) {
    // 16 kHz, 16-bit mono WAV from the app: 32,000 bytes per second after a 44-byte header.
    const seconds = Math.max(0, (audio.size - 44) / 32000);
    const app = (req.headers.get("x-app") || "").replace(/\.exe$/i, "").replace(/[^\w .+-]/g, "").trim().slice(0, 40) || null;
    await env.DB.prepare("INSERT INTO usage (account_id, workspace_id, at, kind, audio_seconds, words, ms, app) VALUES (?, ?, ?, 'stt', ?, ?, ?, ?)")
      .bind(me.id, me.workspace_id, Date.now(), seconds, countWords(data.text || ""), Date.now() - started, app)
      .run();
  }
  return json(data, res.status);
}

async function chat(req: Request, env: Env, me: Account): Promise<Response> {
  const started = Date.now();
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || !Array.isArray(body.messages)) return json({ error: { message: "Bad request" } }, 400);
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
  if (!res) return json({ error: { message: "Cleanup service is unreachable. Try again." } }, 502);
  const data = (await res.json().catch(() => ({}))) as { usage?: { prompt_tokens?: number; completion_tokens?: number } };
  if (res.ok) {
    await env.DB.prepare("INSERT INTO usage (account_id, workspace_id, at, kind, tokens_in, tokens_out, ms) VALUES (?, ?, ?, 'llm', ?, ?, ?)")
      .bind(me.id, me.workspace_id, Date.now(), data.usage?.prompt_tokens ?? 0, data.usage?.completion_tokens ?? 0, Date.now() - started)
      .run();
  }
  return json(data, res.status);
}
