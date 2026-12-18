function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function joinPage(origin: string, code: string): string {
  const link = esc(`${origin}/join/${code}`);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Join Volopay Voice</title>
<style>
body{margin:0;font-family:Inter,"Segoe UI",system-ui,sans-serif;background:#f5f6f8;color:#16181d}
main{max-width:560px;margin:64px auto;background:#fff;border:1px solid #e4e6eb;border-radius:14px;padding:32px}
h1{margin:0 0 8px;font-size:24px}p,li{font-size:15px;line-height:1.6;color:#4b5160}
code{display:block;background:#eef2ff;color:#312e81;border-radius:8px;padding:12px 14px;font-size:14px;word-break:break-all;margin:12px 0}
button{background:#4f46e5;color:#fff;border:none;border-radius:10px;padding:12px 18px;font-weight:600;font-size:14px;cursor:pointer}
</style></head><body><main>
<h1>You're invited to Volopay Voice</h1>
<p>Hold a key, speak, and clean text appears wherever you're typing.</p>
<ol>
<li>Install Volopay Voice with the installer your admin shared.</li>
<li>It opens Settings on first launch. Go to <b>Account</b>.</li>
<li>Paste this invite link and click <b>Join team</b>:</li>
</ol>
<code id="l">${link}</code>
<button id="c" type="button">Copy invite link</button>
<p>Then hold <b>Right Ctrl</b> in any app and start talking.</p>
</main>
<script>document.getElementById('c').addEventListener('click',function(){navigator.clipboard.writeText(document.getElementById('l').textContent);this.textContent='Copied';});</script>
</body></html>`;
}
