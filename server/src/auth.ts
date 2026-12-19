import {
  Account, Env, PUBLIC_DOMAINS, SESSION_COOKIE, SESSION_DAYS, emailDomain, getCookie, hashPassword, json, newId,
  randomToken, redirect, safeNext, setCookie, sha256, validEmail, verifyPassword,
} from "./util";

const ACCOUNT_COLS = "id, email, name, workspace_id, role";

// ---------------- sessions ----------------

export async function sessionAccount(req: Request, env: Env): Promise<Account | null> {
  const token = getCookie(req, SESSION_COOKIE);
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT a.id, a.email, a.name, a.workspace_id, a.role FROM sessions s JOIN accounts a ON a.id = s.account_id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
  )
    .bind(await sha256(token), Date.now())
    .first<Account>();
  return row ?? null;
}

async function startSession(env: Env, accountId: string): Promise<string> {
  const token = randomToken();
  await env.DB.prepare("INSERT INTO sessions (token_hash, account_id, expires_at) VALUES (?, ?, ?)")
    .bind(await sha256(token), accountId, Date.now() + SESSION_DAYS * 864e5)
    .run();
  await env.DB.prepare("UPDATE accounts SET last_seen = ? WHERE id = ?").bind(Date.now(), accountId).run();
  return setCookie(SESSION_COOKIE, token, SESSION_DAYS * 86400);
}

export async function logout(req: Request, env: Env): Promise<Response> {
  const token = getCookie(req, SESSION_COOKIE);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  return json({ ok: true }, 200, { "set-cookie": setCookie(SESSION_COOKIE, "", 0) });
}

// ---------------- workspace auto-join ----------------

/** New accounts join a workspace that has auto-join on for their email domain. */
async function autoJoin(env: Env, accountId: string, email: string): Promise<void> {
  // Workspaces are hidden while the product is individual-only.
  if (!env.WORKSPACES) return;
  const domain = emailDomain(email);
  if (!domain || PUBLIC_DOMAINS.has(domain)) return;
  const ws = await env.DB.prepare("SELECT id FROM workspaces WHERE domain = ? AND auto_join = 1").bind(domain).first<{ id: string }>();
  if (ws) {
    await env.DB.prepare("UPDATE accounts SET workspace_id = ?, role = 'member' WHERE id = ? AND workspace_id IS NULL").bind(ws.id, accountId).run();
  }
}

// ---------------- email + password ----------------

export async function signup(req: Request, env: Env): Promise<Response> {
  const b = (await req.json().catch(() => ({}))) as { name?: string; email?: string; password?: string };
  const name = String(b.name || "").trim().slice(0, 80);
  const email = String(b.email || "").trim().toLowerCase();
  const password = String(b.password || "");
  if (!name) return json({ error: "Please enter your name." }, 400);
  if (!validEmail(email)) return json({ error: "Please enter a valid email address." }, 400);
  if (password.length < 8) return json({ error: "Use at least 8 characters for your password." }, 400);
  const exists = await env.DB.prepare("SELECT id, password_hash FROM accounts WHERE email = ?").bind(email).first<{ id: string; password_hash: string | null }>();
  if (exists) {
    return json({ error: exists.password_hash ? "An account with this email already exists. Log in instead." : "This email signs in with Google. Use Continue with Google." }, 409);
  }
  const id = newId();
  await env.DB.prepare("INSERT INTO accounts (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(id, email, name, await hashPassword(password), Date.now())
    .run();
  await autoJoin(env, id, email);
  return json({ ok: true }, 200, { "set-cookie": await startSession(env, id) });
}

export async function login(req: Request, env: Env): Promise<Response> {
  const b = (await req.json().catch(() => ({}))) as { email?: string; password?: string };
  const email = String(b.email || "").trim().toLowerCase();
  const row = await env.DB.prepare("SELECT id, password_hash, google_sub FROM accounts WHERE email = ?")
    .bind(email)
    .first<{ id: string; password_hash: string | null; google_sub: string | null }>();
  const ok = await verifyPassword(String(b.password || ""), row?.password_hash ?? null);
  if (!row || !ok) {
    if (row && !row.password_hash && row.google_sub) return json({ error: "This email signs in with Google. Use Continue with Google." }, 401);
    return json({ error: "Wrong email or password." }, 401);
  }
  return json({ ok: true }, 200, { "set-cookie": await startSession(env, row.id) });
}

// ---------------- Google sign-in (OAuth 2.0 authorization code) ----------------

const STATE_COOKIE = "vv_oauth";

export function googleEnabled(env: Env): boolean {
  return !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

export function googleStart(req: Request, env: Env): Response {
  const url = new URL(req.url);
  if (!googleEnabled(env)) return redirect("/login?error=google");
  const state = randomToken(16);
  const next = safeNext(url.searchParams.get("next"));
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID!,
    redirect_uri: `${url.origin}/auth/google/callback`,
    response_type: "code",
    scope: "openid email profile",
    state,
    prompt: "select_account",
  });
  return redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`, {
    "set-cookie": setCookie(STATE_COOKIE, `${state}|${next}`, 600),
  });
}

export async function googleCallback(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const [state, next] = (getCookie(req, STATE_COOKIE) || "").split("|");
  const clear = setCookie(STATE_COOKIE, "", 0);
  if (!googleEnabled(env) || !state || url.searchParams.get("state") !== state || !url.searchParams.get("code")) {
    return redirect("/login?error=google", { "set-cookie": clear });
  }
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: url.searchParams.get("code")!,
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: `${url.origin}/auth/google/callback`,
      grant_type: "authorization_code",
    }),
  });
  const tok = (await tokenRes.json().catch(() => ({}))) as { id_token?: string };
  if (!tokenRes.ok || !tok.id_token) return redirect("/login?error=google", { "set-cookie": clear });

  // The ID token came straight from Google's token endpoint over TLS, so its claims can be read directly.
  const claims = JSON.parse(atob(tok.id_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) as {
    sub: string; email?: string; email_verified?: boolean; name?: string; aud?: string;
  };
  if (claims.aud !== env.GOOGLE_CLIENT_ID || !claims.email || !claims.email_verified) {
    return redirect("/login?error=google", { "set-cookie": clear });
  }
  const email = claims.email.toLowerCase();
  let acct = await env.DB.prepare("SELECT id FROM accounts WHERE google_sub = ?").bind(claims.sub).first<{ id: string }>();
  if (!acct) {
    acct = await env.DB.prepare("SELECT id FROM accounts WHERE email = ?").bind(email).first<{ id: string }>();
    if (acct) {
      // Google verified this address, so link it to the existing account.
      await env.DB.prepare("UPDATE accounts SET google_sub = ? WHERE id = ?").bind(claims.sub, acct.id).run();
    } else {
      const id = newId();
      await env.DB.prepare("INSERT INTO accounts (id, email, name, google_sub, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(id, email, (claims.name || email.split("@")[0]).slice(0, 80), claims.sub, Date.now())
        .run();
      await autoJoin(env, id, email);
      acct = { id };
    }
  }
  const session = await startSession(env, acct.id);
  const headers = new Headers({ location: safeNext(next), "cache-control": "no-store" });
  headers.append("set-cookie", session);
  headers.append("set-cookie", clear);
  return new Response(null, { status: 302, headers });
}

export async function accountById(env: Env, id: string): Promise<Account | null> {
  return (await env.DB.prepare(`SELECT ${ACCOUNT_COLS} FROM accounts WHERE id = ?`).bind(id).first<Account>()) ?? null;
}
