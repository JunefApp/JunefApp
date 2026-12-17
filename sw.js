/* ============================================================================
 * Junef PWA Service Worker v28.5
 * - Strictly excludes Auth, Supabase, R2 uploads, private chat media
 * - Network-First for HTML navigations
 * - Deep-Link Notification Clicks (works both when app is open AND closed!)
 * - Web Push (VAPID) + Background checks for:
 *   1) Chat messages (with Group/Chat Name & Group Icon)
 *   2) Calendar events (opens directly on that date!)
 *   3) Account Approval / Rejection notices & Admin Pending Requests
 *   4) Online Game Duel invites (opens Online Duels directly to accept!)
 *   5) Schnell-Chat uploads
 * ============================================================================ */

'use strict';

const CACHE_VERSION = 'junef-shell-v28-5';
const STATIC_CACHE = `${CACHE_VERSION}-static`;
const META_CACHE = 'junef-sw-meta-v1';

const CORE_SHELL_URLS = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './badge-96.png',
  './songs-db.json'
];

const NEVER_CACHE_HOSTS = [
  'supabase.co',
  'supabase.in',
  'r2.cloudflarestorage.com',
  'workers.dev',
  'formsubmit.co'
];

const NEVER_CACHE_PATHS = [
  '/auth/v1/',
  '/rest/v1/',
  '/realtime/',
  '/storage/v1/',
  '/chat-media/',
  '/private/',
  '/presign',
  '/upload'
];

function isSensitiveOrDynamicRequest(request, url) {
  if (request.method !== 'GET') return true;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return true;
  if (request.headers.has('Authorization') || request.headers.has('Range')) return true;
  if (
    url.searchParams.has('ephemeral') ||
    url.searchParams.has('token') ||
    url.searchParams.has('X-Amz-Signature') ||
    url.searchParams.has('vcheck') ||
    url.searchParams.has('upd')
  ) {
    return true;
  }
  const host = url.hostname.toLowerCase();
  if (NEVER_CACHE_HOSTS.some((h) => host === h || host.endsWith('.' + h))) return true;
  const path = url.pathname.toLowerCase();
  if (NEVER_CACHE_PATHS.some((p) => path.includes(p))) return true;
  return false;
}

function isCacheableResponse(response, sameOrigin) {
  if (!response || !response.ok) return false;
  if (sameOrigin && response.type !== 'basic') return false;
  const cc = (response.headers.get('Cache-Control') || '').toLowerCase();
  if (cc.includes('no-store') || cc.includes('private')) return false;
  return true;
}

async function saveSwMeta(key, obj) {
  try {
    const cache = await caches.open(META_CACHE);
    await cache.put(
      new Request('./__sw_meta_' + key),
      new Response(JSON.stringify(obj), { headers: { 'Content-Type': 'application/json' } })
    );
  } catch (e) {}
}

async function loadSwMeta(key) {
  try {
    const cache = await caches.open(META_CACHE);
    const res = await cache.match(new Request('./__sw_meta_' + key));
    if (!res) return null;
    return await res.json();
  } catch (e) {
    return null;
  }
}

function buildFallbackGroupSvgIcon(groupName) {
  const label = String(groupName || 'Chat').trim();
  const words = label.split(/\s+/).filter(Boolean);
  const init = (words.length >= 2 ? (words[0][0] + words[1][0]) : label.slice(0, 2)).toUpperCase() || 'CH';
  const safeInit = init.replace(/[<>&"']/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="192" height="192" viewBox="0 0 192 192"><circle cx="96" cy="96" r="92" fill="#244638" stroke="#f8f7f3" stroke-width="6"/><text x="96" y="114" text-anchor="middle" font-family="sans-serif" font-size="72" font-weight="800" fill="#faf8f4">${safeInit}</text></svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

function buildDeepLinkUrl(data) {
  const d = data || {};
  const qs = new URLSearchParams();
  if (d.view) qs.set('n_view', String(d.view));
  if (d.groupId) qs.set('n_group', String(d.groupId));
  if (d.date) qs.set('n_date', String(d.date));
  if (d.arena) qs.set('n_arena', String(d.arena));
  if (d.snapId) qs.set('n_snap', String(d.snapId));
  if (d.action) qs.set('n_action', String(d.action));
  if (d.subTab) qs.set('n_sub', String(d.subTab));
  if (d.duelId) qs.set('n_duel', String(d.duelId));
  const queryStr = qs.toString();
  return './index.html' + (queryStr ? ('?' + queryStr) : '');
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) =>
        Promise.allSettled(
          CORE_SHELL_URLS.map((url) =>
            cache.add(new Request(url, { cache: 'reload' }))
          )
        )
      )
      .catch(() => undefined)
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith('junef-') && key !== STATIC_CACHE && key !== META_CACHE)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;

  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }

  if (data.type === 'CLEAR_USER_CACHES') {
    event.waitUntil(
      caches.keys().then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== STATIC_CACHE && k !== META_CACHE)
            .map((k) => caches.delete(k))
        )
      )
    );
    return;
  }

  if (data.type === 'SYNC_CONFIG' && data.config) {
    event.waitUntil(saveSwMeta('config', data.config));
    return;
  }

  if (data.type === 'CHECK_BG_NOTIFS') {
    event.waitUntil(checkBackgroundUpdatesInSW());
  }
});

async function showJunefNotification(title, body, tag, extraData, customIcon) {
  const mergedData = Object.assign({ url: buildDeepLinkUrl(extraData) }, extraData || {});
  const opts = {
    body: body || '',
    icon: customIcon || './icon-192.png',
    badge: './badge-96.png',
    tag: tag || ('junef-bg-' + Date.now()),
    renotify: true,
    vibrate: [160, 70, 160],
    data: mergedData
  };
  return self.registration.showNotification(title || 'Junef', opts);
}

async function resolveGroupMetaInSW(cfg, headers, groupId) {
  const cached = cfg && cfg.groupMeta && groupId && cfg.groupMeta[groupId];
  if (cached && cached.name) return { name: cached.name, icon: cached.icon || buildFallbackGroupSvgIcon(cached.name) };
  if (groupId && cfg && cfg.url) {
    try {
      const gRes = await fetch(`${cfg.url}/rest/v1/groups?select=id,name&id=eq.${encodeURIComponent(groupId)}&limit=1`, { headers, cache: 'no-store' });
      if (gRes.ok) {
        const rows = await gRes.json();
        if (Array.isArray(rows) && rows[0] && rows[0].name) {
          return { name: rows[0].name, icon: buildFallbackGroupSvgIcon(rows[0].name) };
        }
      }
    } catch (e) {}
  }
  return { name: 'Gruppenchat', icon: buildFallbackGroupSvgIcon('Chat') };
}

async function checkBackgroundUpdatesInSW() {
  try {
    const cfg = await loadSwMeta('config');
    if (!cfg || !cfg.url || !cfg.key) return;

    const winClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (winClients.some((c) => c.focused || c.visibilityState === 'visible')) return;

    const lastState = (await loadSwMeta('last_check')) || { since: new Date(Date.now() - 15 * 60 * 1000).toISOString() };
    const sinceIso = lastState.since || new Date(Date.now() - 15 * 60 * 1000).toISOString();
    const headers = {
      apikey: cfg.key,
      Authorization: 'Bearer ' + (cfg.accessToken || cfg.key),
      Accept: 'application/json'
    };

    const meName = String(cfg.userName || '').trim().toLowerCase();
    const meId = String(cfg.userId || '').trim();
    const myGroups = Array.isArray(cfg.groupIds) ? cfg.groupIds : [];

    // 1. Account Approval / Rejection Notice (for waiting users)
    if (meId) {
      try {
        const appUrl = `${cfg.url}/rest/v1/app_settings?select=key,value&key=eq.${encodeURIComponent('approval_notice_' + meId)}&limit=1`;
        const appRes = await fetch(appUrl, { headers, cache: 'no-store' });
        if (appRes.ok) {
          const rows = await appRes.json();
          if (Array.isArray(rows) && rows[0] && rows[0].value) {
            const notice = JSON.parse(rows[0].value);
            const lastHandled = ((await loadSwMeta('approval_notified')) || {}).ts || 0;
            if (notice && Number(notice.ts || 0) > lastHandled) {
              const ok = notice.status === 'approved';
              await showJunefNotification(
                ok ? 'Dein Junef-Account wurde freigegeben!' : 'Account-Anfrage nicht freigegeben',
                ok ? 'Willkommen in Junef! Tippe hier, um die App zu öffnen.' : 'Deine Anfrage wurde vom Admin leider nicht freigegeben.',
                'approval-' + meId,
                { view: 'home' }
              );
              await saveSwMeta('approval_notified', { ts: Number(notice.ts || Date.now()) });
            }
          }
        }
      } catch (e) {}
    }

    // 1b. Admin: New Pending Account Requests (deep-links directly to Admin Approvals!)
    if (cfg.isAdmin) {
      try {
        const pUrl = `${cfg.url}/rest/v1/profiles?select=id,name,created_at&approval_status=eq.pending&created_at=gt.${encodeURIComponent(sinceIso)}&order=created_at.desc&limit=3`;
        const pRes = await fetch(pUrl, { headers, cache: 'no-store' });
        if (pRes.ok) {
          const pRows = await pRes.json();
          if (Array.isArray(pRows) && pRows.length > 0) {
            const p = pRows[0];
            await showJunefNotification(
              'Neue Account-Anfrage',
              `${p.name || 'Neues Mitglied'} wartet auf Freigabe — tippen zum Akzeptieren`,
              'pend-' + p.id,
              { view: 'profile', action: 'pending' }
            );
          }
        }
      } catch (e) {}
    }

    // 2. New Chat Messages — show Group/Chat Name & Icon
    try {
      const msgUrl = `${cfg.url}/rest/v1/messages?select=id,group_id,sender_name,content,created_at&created_at=gt.${encodeURIComponent(sinceIso)}&order=created_at.desc&limit=5`;
      const msgRes = await fetch(msgUrl, { headers, cache: 'no-store' });
      if (msgRes.ok) {
        const msgs = await msgRes.json();
        if (Array.isArray(msgs)) {
          for (const m of msgs) {
            if (!m || !m.id) continue;
            if (m.content && m.content.startsWith('__DELETED__:')) continue;
            if (meName && String(m.sender_name || '').trim().toLowerCase() === meName) continue;
            if (myGroups.length && m.group_id && !myGroups.includes(m.group_id)) continue;
            let preview = m.content || 'Neue Nachricht';
            if (preview.startsWith('__MEDIA__:')) preview = 'Neues Medium / Sprachnachricht';
            else if (preview.startsWith('__JINVITE__:')) preview = 'Neue Spieleinladung';
            else if (preview.startsWith('__RPS__:')) preview = 'Schere-Stein-Papier Runde';
            else if (preview.startsWith('__PRAYER__:')) preview = 'Neues Gebetsanliegen';
            else if (preview.startsWith('__COLLAB__:')) preview = 'Gemeinsame Notiz / Tabelle';
            else if (preview.startsWith('__STICKER__:')) preview = 'Neuer Sticker / GIF';
            else if (preview.startsWith('__REPLY__:')) {
              try { preview = JSON.parse(preview.slice(10)).text || 'Neue Antwort'; } catch (e) { preview = 'Neue Antwort'; }
            }
            const grpInfo = await resolveGroupMetaInSW(cfg, headers, m.group_id);
            await showJunefNotification(
              grpInfo.name,
              `${m.sender_name || 'Mitglied'}: ${preview.slice(0, 90)}`,
              'chat-' + (m.group_id || m.id),
              { view: 'chats', groupId: m.group_id },
              grpInfo.icon
            );
            break;
          }
        }
      }
    } catch (e) {}

    // 3. New Online Game Duel Requests (deep-links directly to Online Duels to accept!)
    if (meName) {
      try {
        const duelUrl = `${cfg.url}/rest/v1/quiz_duels?select=id,challenger_name,opponent_name,mode,created_at&status=eq.pending&created_at=gt.${encodeURIComponent(sinceIso)}&order=created_at.desc&limit=5`;
        const duelRes = await fetch(duelUrl, { headers, cache: 'no-store' });
        if (duelRes.ok) {
          const duels = await duelRes.json();
          const mine = (Array.isArray(duels) ? duels : []).find(
            (d) => d && String(d.opponent_name || '').trim().toLowerCase() === meName
          );
          if (mine) {
            await showJunefNotification(
              'Neue Online-Spielanfrage',
              `${mine.challenger_name || 'Jemand'} fordert dich zum Duell heraus — tippen zum Annehmen!`,
              'duel-' + mine.id,
              { view: 'quiz', arena: 'multi', duelId: mine.id }
            );
          }
        }
      } catch (e) {}
    }

    // 4. New Schnell-Chat Posts
    try {
      const snapUrl = `${cfg.url}/rest/v1/fast_chats?select=id,sender_name,caption,created_at&created_at=gt.${encodeURIComponent(sinceIso)}&order=created_at.desc&limit=3`;
      const snapRes = await fetch(snapUrl, { headers, cache: 'no-store' });
      if (snapRes.ok) {
        const snaps = await snapRes.json();
        const fresh = (Array.isArray(snaps) ? snaps : []).find(
          (s) => s && s.id && (!meName || String(s.sender_name || '').trim().toLowerCase() !== meName)
        );
        if (fresh) {
          await showJunefNotification(
            'Neuer Schnell-Chat Beitrag',
            `${fresh.sender_name || 'Mitglied'}: ${(fresh.caption || 'Hat einen neuen Moment geteilt').slice(0, 80)}`,
            'snap-' + fresh.id,
            { view: 'fastchat', snapId: fresh.id }
          );
        }
      }
    } catch (e) {}

    // 5. New Calendar Events (deep-links directly to Calendar on that date!)
    try {
      const evUrl = `${cfg.url}/rest/v1/events?select=id,title,event_date,event_time,created_at&created_at=gt.${encodeURIComponent(sinceIso)}&order=created_at.desc&limit=3`;
      const evRes = await fetch(evUrl, { headers, cache: 'no-store' });
      if (evRes.ok) {
        const evs = await evRes.json();
        if (Array.isArray(evs) && evs.length > 0) {
          const ev = evs[0];
          await showJunefNotification(
            'Neuer Termin im Kalender',
            `${ev.title || 'Termin'} (${ev.event_date || ''})`,
            'bg-ev-' + ev.id,
            { view: 'calendar', date: ev.event_date || '' }
          );
        }
      }
    } catch (e) {}

    await saveSwMeta('last_check', { since: new Date().toISOString() });
  } catch (e) {}
}

self.addEventListener('push', (event) => {
  let payload = { title: 'Junef', body: 'Neue Aktivität in Junef.', tag: 'junef-push', view: 'home' };
  if (event.data) {
    try {
      payload = Object.assign(payload, event.data.json());
    } catch {
      payload.body = event.data.text() || payload.body;
    }
  }
  const pushTitle = payload.groupName || payload.chatName || payload.title || 'Junef';
  const pushIcon = payload.icon || ((payload.groupName || payload.chatName || payload.view === 'chats') ? buildFallbackGroupSvgIcon(pushTitle) : './icon-192.png');
  const navData = {
    view: payload.view || 'home',
    groupId: payload.groupId || '',
    date: payload.date || '',
    arena: payload.arena || '',
    snapId: payload.snapId || '',
    action: payload.action || '',
    subTab: payload.subTab || '',
    duelId: payload.duelId || ''
  };
  event.waitUntil(
    showJunefNotification(
      pushTitle,
      payload.body,
      payload.groupId ? ('chat-' + payload.groupId) : payload.tag,
      navData,
      pushIcon
    )
  );
});

self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'junef-bg-sync') {
    event.waitUntil(checkBackgroundUpdatesInSW());
  }
});

self.addEventListener('sync', (event) => {
  if (event.tag === 'junef-bg-sync') {
    event.waitUntil(checkBackgroundUpdatesInSW());
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification && event.notification.data) || {};
  const deepUrl = buildDeepLinkUrl(data);
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.focus();
          client.postMessage({ type: 'NAVIGATE_FROM_NOTIF', data });
          return;
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(deepUrl);
    })
  );
});

function buildOfflineFallbackResponse() {
  const html = `<!DOCTYPE html>
<html lang="de">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <title>Junef - Offline</title>
  <style>
    body { margin:0; min-height:100dvh; display:grid; place-items:center; background:#f8f7f3; color:#1d352a; font-family:Georgia,serif; padding:24px; }
    .card { max-width:400px; background:rgba(255,255,255,0.92); border:1px solid rgba(29,53,42,0.18); border-radius:4px 18px 4px 18px; padding:26px; text-align:center; }
    h1 { margin:12px 0 8px; font-size:1.35rem; }
    p { margin:0 0 18px; line-height:1.5; font-family:system-ui,sans-serif; font-size:0.93rem; color:#4f5b54; }
    button { background:#1d352a; color:#fff; border:0; border-radius:3px 10px 3px 10px; padding:11px 20px; font-size:0.93rem; font-weight:700; cursor:pointer; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Gerade offline</h1>
    <p>Junef konnte gerade keine Verbindung herstellen. Deine lokalen Daten bleiben erhalten — lade kurz neu, sobald du wieder Netz hast.</p>
    <button type="button" onclick="location.reload()">Erneut versuchen</button>
  </div>
</body>
</html>`;
  return new Response(html, {
    status: 503,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  let url;
  try { url = new URL(request.url); } catch { return; }

  if (isSensitiveOrDynamicRequest(request, url)) return;

  const sameOrigin = url.origin === self.location.origin;

  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const networkResponse = await fetch(request, { cache: 'no-cache' });
          if (isCacheableResponse(networkResponse, sameOrigin)) {
            const cache = await caches.open(STATIC_CACHE);
            cache.put('./index.html', networkResponse.clone()).catch(() => undefined);
          }
          return networkResponse;
        } catch {
          const cached =
            (await caches.match(request)) ||
            (await caches.match('./index.html')) ||
            (await caches.match('./'));
          return cached || buildOfflineFallbackResponse();
        }
      })()
    );
    return;
  }

  if (!sameOrigin) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(STATIC_CACHE);
      const cached = await cache.match(request);

      const fetchPromise = fetch(request)
        .then((networkResponse) => {
          if (isCacheableResponse(networkResponse, true)) {
            cache.put(request, networkResponse.clone()).catch(() => undefined);
          }
          return networkResponse;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(fetchPromise);
        return cached;
      }

      const fresh = await fetchPromise;
      return fresh || new Response('Offline', { status: 503, statusText: 'Offline' });
    })()
  );
});
// Junef SW v28.5
