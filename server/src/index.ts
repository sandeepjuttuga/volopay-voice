/**
 * Yap server (Cloudflare Worker + D1).
 *
 * Public pages:   /  /signup  /login  /auth/google  /download
 * Signed-in web:  /app (your account)  /admin (your workspace, admins only)
 *                 /connect/:code (approve the desktop app)  /invite/:token
 * JSON:           /api/*  (cookie session)   /v1/* (desktop app, bearer token)
 */
import { api } from "./api";
import { googleCallback, googleEnabled, googleStart, login, sessionAccount, signup } from "./auth";
import { PAGES } from "./pages";
import { Env, html, json, redirect } from "./util";
import { v1 } from "./v1";

export type { Env } from "./util";

function page(name: keyof typeof PAGES, env: Env): Response {
  // Pages read their settings from this small JSON blob; nothing user-supplied goes in it.
  const cfg = JSON.stringify({ google: googleEnabled(env) });
  return html(PAGES[name].replace("__CONFIG__", cfg));
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    try {
      if (path.startsWith("/v1/")) return await v1(req, env, path.slice(3), url);
      if (path.startsWith("/api/")) {
        if (req.method !== "GET" && req.headers.get("x-vv") !== "1") return json({ error: "Bad request" }, 400);
        if (path === "/api/auth/signup" && req.method === "POST") return await signup(req, env);
        if (path === "/api/auth/login" && req.method === "POST") return await login(req, env);
        return await api(req, env, path.slice(4), url);
      }
      if (req.method !== "GET") return json({ error: "Not found" }, 404);

      if (path === "/auth/google") return googleStart(req, env);
      if (path === "/auth/google/callback") return await googleCallback(req, env);
      if (path === "/") return page("landing", env);
      if (path === "/download") return page("landing", env);
      // Installers are static files; this only runs when one hasn't been published yet.
      if (path.startsWith("/download/")) {
        return new Response("The installer isn't published yet. Try again in about 15 minutes.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
      }
      if (path === "/signup" || path === "/login") {
        if (await sessionAccount(req, env)) return redirect(url.searchParams.get("next")?.startsWith("/") ? url.searchParams.get("next")! : "/app");
        return page("auth", env);
      }

      // Signed-in pages: send people to log in first, then bring them back.
      const needsLogin = path === "/app" || path === "/admin" || path.startsWith("/connect/") || path.startsWith("/invite/");
      if (needsLogin) {
        const me = await sessionAccount(req, env);
        if (!me) {
          const mode = path.startsWith("/invite/") ? "signup" : "login";
          return redirect(`/${mode}?next=${encodeURIComponent(path)}`);
        }
        if (path === "/app") return page("app", env);
        if (path === "/admin") return env.WORKSPACES && (me.role === "owner" || me.role === "admin") ? page("admin", env) : redirect("/app");
        if (path.startsWith("/connect/")) return page("connect", env);
        if (path.startsWith("/invite/")) return env.WORKSPACES ? page("invite", env) : redirect("/app");
      }
      return new Response("Not found", { status: 404 });
    } catch (e) {
      console.error(e);
      return json({ error: "Server error" }, 500);
    }
  },
};
