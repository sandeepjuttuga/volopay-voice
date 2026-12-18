var CONFIG = __CONFIG__;
function $(id) { return document.getElementById(id); }
function el(tag, props, children) {
  var e = document.createElement(tag);
  if (props) Object.keys(props).forEach(function (k) {
    if (k === "text") e.textContent = props[k];
    else if (k === "on") Object.keys(props.on).forEach(function (ev) { e.addEventListener(ev, props.on[ev]); });
    else if (k === "value") e.value = props[k];
    else e.setAttribute(k, props[k]);
  });
  (children || []).forEach(function (c) { if (c != null) e.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
  return e;
}
function toast(msg) { var t = $("toast"); if (!t) return; t.textContent = msg; t.style.display = "block"; clearTimeout(t._h); t._h = setTimeout(function () { t.style.display = "none"; }, 2600); }
function call(method, path, body) {
  return fetch(path, {
    method: method,
    headers: { "content-type": "application/json", "x-vv": "1" },
    credentials: "same-origin",
    body: body ? JSON.stringify(body) : undefined
  }).then(function (r) {
    return r.json().catch(function () { return {}; }).then(function (j) {
      if (r.status === 401 && path.indexOf("/api/auth/") !== 0) { location.href = "/login?next=" + encodeURIComponent(location.pathname); throw new Error("Please log in."); }
      if (!r.ok) throw new Error(j.error || "Something went wrong. Try again.");
      return j;
    });
  });
}
function ago(ms) {
  if (!ms) return "Never";
  var s = (Date.now() - ms) / 1000;
  if (s < 120) return "Just now";
  if (s < 3600) return Math.round(s / 60) + " min ago";
  if (s < 86400) return Math.round(s / 3600) + " h ago";
  return Math.round(s / 86400) + " days ago";
}
function copyBox(link, label) {
  return el("span", { class: "copy" }, [el("code", { text: link }), el("button", { class: "link", type: "button", text: label || "Copy", on: { click: function () { navigator.clipboard.writeText(link); toast("Copied"); } } })]);
}
function logout() { call("POST", "/api/logout").finally(function () { location.href = "/"; }); }
var MIC = '<svg width="15" height="15" viewBox="0 0 14 14" aria-hidden="true"><rect x="4.5" y="1" width="5" height="8" rx="2.5" fill="none" stroke="#fff" stroke-width="1.4"/><path d="M2.5 7a4.5 4.5 0 009 0M7 11.5V13" fill="none" stroke="#fff" stroke-width="1.4" stroke-linecap="round"/></svg>';
document.querySelectorAll(".logo").forEach(function (l) { l.innerHTML = MIC; });
