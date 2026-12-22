// The branch picker of the dev site: the Cloudflare project "patra-bus-dev" (root wrangler.jsonc), never production.
// Static files are served as before, without this script. Only /__b/* comes here:
//   /__b/api/list      the open pull requests, for the DEV panel (web/js/dev-switch.js)
//   /__b/<slug>/...    the files of that branch, read from its own Cloudflare preview
// One address for every branch = the same favourites, permissions and installed app (docs/CI-AND-DEPLOY.md section 14).
// It is a plain file server: it sends no cookie, no body and nothing about the device to anyone.
const REPO = 'CostGal/patra-bus';
const HOST = 'patra-bus-dev.patra-bus.workers.dev';
const SLUG = /^[a-z](?:[a-z0-9-]*[a-z0-9])?$/;
const LIST_MS = 60_000;

// Pure, for tests: a branch name -> its Cloudflare preview alias (same rule as wrangler's generatePreviewAlias).
// A name too long for a DNS label gets a hash of the full name, as wrangler does.
export async function slugOf(branch) {
  const slug = branch.replace(/[^a-zA-Z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
  const room = 63 - 'patra-bus-dev'.length - 1;
  if (slug.length <= room) return slug;
  const sum = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(branch));
  const hash = [...new Uint8Array(sum)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 4);
  return `${slug.slice(0, room - 5).replace(/-+$/, '')}-${hash}`;
}

let last = null; // { at, body }: spares GitHub's hourly limit; also the answer when GitHub says no

async function list(fetchFn, now) {
  if (!last || now - last.at > LIST_MS) {
    try {
      const res = await fetchFn(`https://api.github.com/repos/${REPO}/pulls?state=open&per_page=50`, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'dev-site-branch-picker' },
      });
      if (!res.ok) throw new Error(`GitHub ${res.status}`);
      const pulls = (await res.json()).filter((p) => p.head?.repo?.full_name === REPO); // forks have no preview
      last = { at: now, body: await Promise.all(pulls.map(async (p) => ({ slug: await slugOf(p.head.ref), pr: p.number, title: p.title, base: p.base.ref }))) };
    } catch (err) {
      if (!last) return Response.json({ error: String(err.message || err) }, { status: 502, headers: { 'cache-control': 'no-store' } });
    }
  }
  return Response.json(last.body, { headers: { 'cache-control': 'no-store' } });
}

const missing = (slug, why) => new Response(`<!doctype html><html lang="el"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>Telematica DEV</title>
<body style="font:17px/1.5 system-ui;padding:80px 24px;text-align:center"><p>Αυτό το branch δεν άνοιξε.<br>This branch did not open.</p>
<p style="opacity:.6;font-size:14px">${slug} · ${why}</p>
<p><a href="/" style="display:inline-block;padding:12px 24px;border-radius:999px;background:#e8590c;color:#fff;text-decoration:none">Πίσω στο dev / Back to dev</a></p>`,
{ status: 502, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });

async function branchFile(request, url, slug, rest, fetchFn) {
  const headers = new Headers();
  for (const k of ['accept', 'if-none-match', 'range']) if (request.headers.get(k)) headers.set(k, request.headers.get(k));
  const page = request.headers.get('sec-fetch-mode') === 'navigate' || !rest;
  let res;
  try { res = await fetchFn(`https://${slug}-${HOST}/${rest}${url.search}`, { headers }); } catch { return missing(slug, 'fetch'); }
  if (page && !res.ok && res.status !== 304) return missing(slug, res.status);
  if (!(res.headers.get('content-type') || '').includes('text/html') || !res.ok) return res;
  // Branches from `main` have no DEV button: every page gets the script that adds it, so there is always a way back.
  const html = (await res.text()).replace('</body>', '<script type="module" src="/js/dev-switch.js"></script></body>');
  // no-store: the page differs from its preview, so its etag must not be used to check it
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
}

export async function handle(request, fetchFn = fetch, now = Date.now()) {
  const url = new URL(request.url);
  const m = url.pathname.match(/^\/__b\/([^/]+)(\/(.*))?$/s);
  if (!m || (request.method !== 'GET' && request.method !== 'HEAD')) return new Response('Not found', { status: 404 });
  const [, slug, slash, rest = ''] = m;
  if (slug === 'api') return rest === 'list' ? list(fetchFn, now) : new Response('Not found', { status: 404 });
  if (!SLUG.test(slug)) return new Response('Not found', { status: 404 });
  if (!slash) return Response.redirect(`${url.origin}/__b/${slug}/${url.search}`, 302);
  return branchFile(request, url, slug, rest, fetchFn);
}

export default { fetch: (request) => handle(request) };
