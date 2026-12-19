/** JSON API for the web app (/api/*) and the workspace admin (/api/admin/*). Cookie session auth. */
import { googleEnabled, logout, sessionAccount } from "./auth";
import { stats } from "./stats";
import {
  Account, DEFAULT_MONTHLY_MINUTES, Env, PUBLIC_DOMAINS, emailDomain, json, monthStart, newId, randomToken, sha256,
  validEmail,
} from "./util";

const PRICE = { sttPerHour: 0.04, llmIn: 0.075 / 1e6, llmOut: 0.3 / 1e6 };

type Workspace = { id: string; name: string; domain: string | null; auto_join: number; monthly_minutes: number; modes: string };

export async function api(req: Request, env: Env, path: string, url: URL): Promise<Response> {
  // Non-GET calls must carry our header: a cross-site form can't set it, so this blocks CSRF.
  if (req.method !== "GET" && req.headers.get("x-vv") !== "1") return json({ error: "Bad request" }, 400);
  if (path === "/logout" && req.method === "POST") return logout(req, env);

  const me = await sessionAccount(req, env);
  if (!me) return json({ error: "Please log in." }, 401);
  const body = req.method === "GET" || req.method === "DELETE" ? {} : ((await req.json().catch(() => ({}))) as Record<string, any>);

  if (path.startsWith("/admin/")) return admin(env, me, req.method, path.slice(6), body, url);

  // ----- me -----
  if (path === "/me" && req.method === "GET") return json(await mePayload(env, me));
  if (path === "/stats" && req.method === "GET") return json(await stats(env, me.id, Number(url.searchParams.get("tz") ?? 0)));
  if (path === "/prefs" && req.method === "GET") {
    const row = await env.DB.prepare("SELECT prefs FROM accounts WHERE id = ?").bind(me.id).first<{ prefs: string | null }>();
    return json({ prefs: row?.prefs ? JSON.parse(row.prefs) : null });
  }
  if (path === "/history" && req.method === "GET") {
    // When, which app and how many words. The text itself is never sent to or stored on the server.
    const rows = await env.DB.prepare(
      "SELECT at, app, words, audio_seconds AS seconds FROM usage WHERE account_id = ? AND kind = 'stt' ORDER BY at DESC LIMIT 501",
    ).bind(me.id).all<{ at: number; app: string | null; words: number; seconds: number }>();
    const items = rows.results.slice(0, 500);
    return json({ items, more: rows.results.length > 500 });
  }
  if (path === "/me" && req.method === "POST") {
    const name = String(body.name || "").trim().slice(0, 80);
    if (name) await env.DB.prepare("UPDATE accounts SET name = ? WHERE id = ?").bind(name, me.id).run();
    return json({ ok: true });
  }

  // ----- personal words and snippets -----
  if (path === "/my/words") return listEdit(env, req.method, "acct", me.id, "words", body, url);
  if (path === "/my/snippets") return listEdit(env, req.method, "acct", me.id, "snippets", body, url);

  // ----- devices -----
  const dev = path.match(/^\/devices\/([a-f0-9]+)$/);
  if (dev && req.method === "DELETE") {
    await env.DB.prepare("DELETE FROM devices WHERE id = ? AND account_id = ?").bind(dev[1], me.id).run();
    return json({ ok: true });
  }

  // ----- connect the desktop app -----
  const conn = path.match(/^\/connect\/([A-Z0-9]{8})$/);
  if (conn && req.method === "GET") {
    const r = await env.DB.prepare("SELECT device_name, os, created_at, account_id FROM connect_requests WHERE code = ?").bind(conn[1]).first<any>();
    if (!r || r.created_at < Date.now() - 10 * 60e3) return json({ error: "This sign-in request expired. Click Sign in in the app again." }, 404);
    return json({ device_name: r.device_name, os: r.os, approved: !!r.account_id });
  }
  if (conn && req.method === "POST") {
    const token = randomToken();
    const res = await env.DB.prepare(
      "UPDATE connect_requests SET account_id = ?, device_token = ? WHERE code = ? AND account_id IS NULL AND created_at > ?",
    )
      .bind(me.id, token, conn[1], Date.now() - 10 * 60e3)
      .run();
    if (!res.meta.changes) return json({ error: "This sign-in request expired. Click Sign in in the app again." }, 404);
    const r = await env.DB.prepare("SELECT device_name, os, version FROM connect_requests WHERE code = ?").bind(conn[1]).first<any>();
    await env.DB.prepare("INSERT INTO devices (id, token_hash, account_id, name, os, version, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(newId(), await sha256(token), me.id, r?.device_name ?? "Computer", r?.os ?? "", r?.version ?? "", Date.now(), Date.now())
      .run();
    return json({ ok: true });
  }

  // ----- workspaces -----
  if (path === "/workspaces" && req.method === "POST") {
    if (!env.WORKSPACES) return json({ error: "Workspaces are not available." }, 404);
    if (me.workspace_id) return json({ error: "You're already in a workspace." }, 409);
    const name = String(body.name || "").trim().slice(0, 80);
    if (!name) return json({ error: "Give your workspace a name." }, 400);
    const domain = emailDomain(me.email);
    const canAutoJoin = !PUBLIC_DOMAINS.has(domain);
    const id = newId();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO workspaces (id, name, domain, auto_join, monthly_minutes, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(id, name, canAutoJoin ? domain : null, canAutoJoin && body.auto_join ? 1 : 0, DEFAULT_MONTHLY_MINUTES, Date.now()),
      env.DB.prepare("UPDATE accounts SET workspace_id = ?, role = 'owner' WHERE id = ?").bind(id, me.id),
    ]);
    return json({ ok: true, id });
  }
  if (path === "/workspace/leave" && req.method === "POST") {
    if (!me.workspace_id) return json({ ok: true });
    if (me.role === "owner") {
      const others = await env.DB.prepare("SELECT COUNT(*) AS n FROM accounts WHERE workspace_id = ? AND id != ?").bind(me.workspace_id, me.id).first<{ n: number }>();
      if ((others?.n ?? 0) > 0) return json({ error: "You're the owner. Make someone else owner in the admin page first." }, 409);
      await deleteWorkspace(env, me.workspace_id);
    }
    await env.DB.prepare("UPDATE accounts SET workspace_id = NULL, role = NULL WHERE id = ?").bind(me.id).run();
    return json({ ok: true });
  }

  // ----- invites -----
  const inv = path.match(/^\/invites\/([a-f0-9]{32,64})$/);
  if (inv) {
    const row = await env.DB.prepare(
      "SELECT i.email, i.role, i.workspace_id, w.name FROM invites i JOIN workspaces w ON w.id = i.workspace_id WHERE i.token = ?",
    )
      .bind(inv[1])
      .first<{ email: string; role: string; workspace_id: string; name: string }>();
    if (!row) return json({ error: "This invite is no longer valid. Ask your admin for a new one." }, 404);
    if (req.method === "GET") return json({ workspace: row.name, email: row.email, your_email: me.email, in_workspace: me.workspace_id });
    if (req.method === "POST") {
      if (row.email.toLowerCase() !== me.email.toLowerCase()) {
        return json({ error: `This invite is for ${row.email}. Log in with that email to accept it.` }, 403);
      }
      if (me.workspace_id && me.workspace_id !== row.workspace_id) return json({ error: "Leave your current workspace first (on your account page)." }, 409);
      await env.DB.batch([
        env.DB.prepare("UPDATE accounts SET workspace_id = ?, role = ? WHERE id = ?").bind(row.workspace_id, row.role, me.id),
        env.DB.prepare("DELETE FROM invites WHERE token = ?").bind(inv[1]),
      ]);
      return json({ ok: true });
    }
  }
  return json({ error: "Not found" }, 404);
}

async function deleteWorkspace(env: Env, wsId: string) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM invites WHERE workspace_id = ?").bind(wsId),
    env.DB.prepare("DELETE FROM words WHERE owner_type = 'ws' AND owner_id = ?").bind(wsId),
    env.DB.prepare("DELETE FROM snippets WHERE owner_type = 'ws' AND owner_id = ?").bind(wsId),
    env.DB.prepare("UPDATE accounts SET workspace_id = NULL, role = NULL WHERE workspace_id = ?").bind(wsId),
    env.DB.prepare("DELETE FROM workspaces WHERE id = ?").bind(wsId),
  ]);
}

export async function usageThisMonth(env: Env, accountId: string) {
  const r = await env.DB.prepare(
    `SELECT COALESCE(SUM(audio_seconds),0) AS secs, COALESCE(SUM(words),0) AS words,
            COALESCE(SUM(CASE WHEN kind='stt' THEN 1 ELSE 0 END),0) AS dictations
     FROM usage WHERE account_id = ? AND at >= ?`,
  )
    .bind(accountId, monthStart())
    .first<{ secs: number; words: number; dictations: number }>();
  return r ?? { secs: 0, words: 0, dictations: 0 };
}

export async function monthlyLimitMinutes(env: Env, me: Account): Promise<number> {
  if (!me.workspace_id) return DEFAULT_MONTHLY_MINUTES;
  const ws = await env.DB.prepare("SELECT monthly_minutes FROM workspaces WHERE id = ?").bind(me.workspace_id).first<{ monthly_minutes: number }>();
  return ws?.monthly_minutes ?? DEFAULT_MONTHLY_MINUTES;
}

async function mePayload(env: Env, me: Account) {
  const [ws, usage, devices, limit] = await Promise.all([
    me.workspace_id ? env.DB.prepare("SELECT id, name, domain, auto_join, monthly_minutes FROM workspaces WHERE id = ?").bind(me.workspace_id).first<Workspace>() : null,
    usageThisMonth(env, me.id),
    env.DB.prepare("SELECT id, name, os, version, created_at, last_seen FROM devices WHERE account_id = ? ORDER BY last_seen DESC").bind(me.id).all(),
    monthlyLimitMinutes(env, me),
  ]);
  return {
    account: { id: me.id, name: me.name, email: me.email, role: me.role },
    workspace: ws,
    usage: { minutes: Math.round(usage.secs / 6) / 10, words: usage.words, dictations: usage.dictations, limit_minutes: limit },
    devices: devices.results,
    google_enabled: googleEnabled(env),
  };
}

/** GET / POST / DELETE on a word or snippet list owned by an account or a workspace. */
async function listEdit(env: Env, method: string, ownerType: "acct" | "ws", ownerId: string, kind: "words" | "snippets", body: any, url: URL): Promise<Response> {
  if (kind === "words") {
    if (method === "GET") {
      const r = await env.DB.prepare("SELECT word, sounds_like FROM words WHERE owner_type = ? AND owner_id = ? ORDER BY word").bind(ownerType, ownerId).all<{ word: string; sounds_like: string }>();
      return json(r.results.map((w) => ({ word: w.word, sounds_like: JSON.parse(w.sounds_like || "[]") })));
    }
    if (method === "POST") {
      const word = String(body.word || "").trim().slice(0, 80);
      if (!word) return json({ error: "Enter a word." }, 400);
      const sounds = Array.isArray(body.sounds_like) ? body.sounds_like.map((s: unknown) => String(s).trim()).filter(Boolean).slice(0, 10) : [];
      const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM words WHERE owner_type = ? AND owner_id = ?").bind(ownerType, ownerId).first<{ n: number }>();
      if ((count?.n ?? 0) >= 500) return json({ error: "The dictionary is full (500 words)." }, 400);
      await env.DB.prepare("INSERT OR REPLACE INTO words (owner_type, owner_id, word, sounds_like, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(ownerType, ownerId, word, JSON.stringify(sounds), Date.now())
        .run();
      return json({ ok: true });
    }
    if (method === "DELETE") {
      await env.DB.prepare("DELETE FROM words WHERE owner_type = ? AND owner_id = ? AND word = ?").bind(ownerType, ownerId, url.searchParams.get("word") || "").run();
      return json({ ok: true });
    }
  } else {
    if (method === "GET") {
      const r = await env.DB.prepare("SELECT trigger, text FROM snippets WHERE owner_type = ? AND owner_id = ? ORDER BY trigger").bind(ownerType, ownerId).all();
      return json(r.results);
    }
    if (method === "POST") {
      const trigger = String(body.trigger || "").trim().slice(0, 80);
      const text = String(body.text || "").slice(0, 4000);
      if (!trigger || !text.trim()) return json({ error: "Enter a trigger and the text to paste." }, 400);
      await env.DB.prepare("INSERT OR REPLACE INTO snippets (owner_type, owner_id, trigger, text, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(ownerType, ownerId, trigger, text, Date.now())
        .run();
      return json({ ok: true });
    }
    if (method === "DELETE") {
      await env.DB.prepare("DELETE FROM snippets WHERE owner_type = ? AND owner_id = ? AND trigger = ?").bind(ownerType, ownerId, url.searchParams.get("trigger") || "").run();
      return json({ ok: true });
    }
  }
  return json({ error: "Not found" }, 404);
}

// ---------------- workspace admin ----------------

async function admin(env: Env, me: Account, method: string, path: string, body: any, url: URL): Promise<Response> {
  if (!me.workspace_id || (me.role !== "owner" && me.role !== "admin")) return json({ error: "Only workspace admins can do this." }, 403);
  const ws = me.workspace_id;

  if (path === "/overview" && method === "GET") {
    const weekAgo = Date.now() - 7 * 864e5;
    const start = monthStart();
    const [info, members, invites, totals, latency] = await Promise.all([
      env.DB.prepare("SELECT id, name, domain, auto_join, monthly_minutes, modes FROM workspaces WHERE id = ?").bind(ws).first<Workspace>(),
      env.DB.prepare(
        `SELECT a.id, a.name, a.email, a.role, a.last_seen,
           (SELECT COUNT(*) FROM usage u WHERE u.account_id = a.id AND u.kind = 'stt' AND u.at >= ?) AS dictations_7d,
           (SELECT COALESCE(SUM(words),0) FROM usage u WHERE u.account_id = a.id AND u.kind = 'stt' AND u.at >= ?) AS words_month,
           (SELECT COALESCE(SUM(audio_seconds),0) FROM usage u WHERE u.account_id = a.id AND u.at >= ?) AS secs_month,
           (SELECT MAX(version) FROM devices d WHERE d.account_id = a.id) AS version,
           (SELECT MAX(last_seen) FROM devices d WHERE d.account_id = a.id) AS app_seen
         FROM accounts a WHERE a.workspace_id = ? ORDER BY a.name`,
      )
        .bind(weekAgo, start, start, ws)
        .all<any>(),
      env.DB.prepare("SELECT token, email, role, created_at FROM invites WHERE workspace_id = ? ORDER BY created_at DESC").bind(ws).all<any>(),
      env.DB.prepare(
        `SELECT COALESCE(SUM(audio_seconds),0) AS secs, COALESCE(SUM(tokens_in),0) AS tin, COALESCE(SUM(tokens_out),0) AS tout,
                COALESCE(SUM(words),0) AS words, COALESCE(SUM(CASE WHEN kind='stt' THEN 1 ELSE 0 END),0) AS dictations
         FROM usage WHERE workspace_id = ? AND at >= ?`,
      )
        .bind(ws, start)
        .first<any>(),
      env.DB.prepare("SELECT ms FROM usage WHERE workspace_id = ? AND kind = 'stt' AND at >= ? ORDER BY ms").bind(ws, weekAgo).all<{ ms: number }>(),
    ]);
    const ms = latency.results.map((r) => r.ms);
    const cost = (totals.secs / 3600) * PRICE.sttPerHour + totals.tin * PRICE.llmIn + totals.tout * PRICE.llmOut;
    return json({
      workspace: { ...info, modes: JSON.parse(info?.modes || "[]"), auto_join: !!info?.auto_join, domain_allowed: !PUBLIC_DOMAINS.has(emailDomain(me.email)) },
      me: { id: me.id, role: me.role },
      totals: {
        members: members.results.length,
        active_7d: members.results.filter((m) => m.dictations_7d > 0).length,
        words_month: totals.words,
        dictations_month: totals.dictations,
        cost_month_usd: Math.round(cost * 100) / 100,
        median_ms_7d: ms.length ? ms[Math.floor(ms.length / 2)] : null,
      },
      members: members.results.map((m) => ({ ...m, minutes_month: Math.round(m.secs_month / 6) / 10 })),
      invites: invites.results.map((i) => ({ ...i, link: `${url.origin}/invite/${i.token}` })),
    });
  }

  if (path === "/settings" && method === "POST") {
    const name = String(body.name || "").trim().slice(0, 80);
    const minutes = Math.max(10, Math.min(6000, Number(body.monthly_minutes) || DEFAULT_MONTHLY_MINUTES));
    const domain = emailDomain(me.email);
    const autoJoin = body.auto_join && !PUBLIC_DOMAINS.has(domain) ? 1 : 0;
    await env.DB.prepare("UPDATE workspaces SET name = COALESCE(NULLIF(?, ''), name), monthly_minutes = ?, auto_join = ?, domain = ? WHERE id = ?")
      .bind(name, minutes, autoJoin, PUBLIC_DOMAINS.has(domain) ? null : domain, ws)
      .run();
    return json({ ok: true });
  }

  if (path === "/invites" && method === "POST") {
    const email = String(body.email || "").trim().toLowerCase();
    if (!validEmail(email)) return json({ error: "Enter a valid email address." }, 400);
    const role = body.role === "admin" ? "admin" : "member";
    const existing = await env.DB.prepare("SELECT workspace_id FROM accounts WHERE email = ?").bind(email).first<{ workspace_id: string | null }>();
    if (existing?.workspace_id === ws) return json({ error: "That person is already in this workspace." }, 409);
    const token = randomToken(16);
    await env.DB.prepare("INSERT INTO invites (token, workspace_id, email, role, created_at) VALUES (?, ?, ?, ?, ?)").bind(token, ws, email, role, Date.now()).run();
    return json({ link: `${url.origin}/invite/${token}` });
  }
  const invDel = path.match(/^\/invites\/([a-f0-9]+)$/);
  if (invDel && method === "DELETE") {
    await env.DB.prepare("DELETE FROM invites WHERE token = ? AND workspace_id = ?").bind(invDel[1], ws).run();
    return json({ ok: true });
  }

  const mem = path.match(/^\/members\/([a-f0-9]+)\/(role|remove)$/);
  if (mem && method === "POST") {
    const [, id, action] = mem;
    const target = await env.DB.prepare("SELECT role FROM accounts WHERE id = ? AND workspace_id = ?").bind(id, ws).first<{ role: string }>();
    if (!target) return json({ error: "Not in this workspace." }, 404);
    if (target.role === "owner" && me.role !== "owner") return json({ error: "Only the owner can change the owner." }, 403);
    if (action === "remove") {
      if (id === me.id) return json({ error: "Use Leave workspace on your account page." }, 400);
      if (target.role === "owner") return json({ error: "Make someone else owner first." }, 400);
      await env.DB.prepare("UPDATE accounts SET workspace_id = NULL, role = NULL WHERE id = ?").bind(id).run();
      return json({ ok: true });
    }
    const role = String(body.role);
    if (!["owner", "admin", "member"].includes(role)) return json({ error: "Unknown role." }, 400);
    if (role === "owner") {
      if (me.role !== "owner") return json({ error: "Only the owner can hand over ownership." }, 403);
      await env.DB.batch([
        env.DB.prepare("UPDATE accounts SET role = 'admin' WHERE id = ?").bind(me.id),
        env.DB.prepare("UPDATE accounts SET role = 'owner' WHERE id = ?").bind(id),
      ]);
    } else {
      if (id === me.id && me.role === "owner") return json({ error: "Hand over ownership first." }, 400);
      await env.DB.prepare("UPDATE accounts SET role = ? WHERE id = ?").bind(role, id).run();
    }
    return json({ ok: true });
  }

  if (path === "/words") return listEdit(env, method, "ws", ws, "words", body, url);
  if (path === "/snippets") return listEdit(env, method, "ws", ws, "snippets", body, url);

  if (path === "/modes" && method === "POST") {
    if (!Array.isArray(body.modes)) return json({ error: "modes must be a list" }, 400);
    const modes = body.modes.slice(0, 20).map((x: any) => ({
      name: String(x.name || "").slice(0, 40),
      match_apps: Array.isArray(x.match_apps) ? x.match_apps.map(String).slice(0, 20) : [],
      style: String(x.style || "").slice(0, 1000),
    }));
    await env.DB.prepare("UPDATE workspaces SET modes = ? WHERE id = ?").bind(JSON.stringify(modes), ws).run();
    return json({ ok: true });
  }
  return json({ error: "Not found" }, 404);
}
