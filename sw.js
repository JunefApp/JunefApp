/* ============================================================================
 * Junef PWA Service Worker v30.8
 * - Strictly excludes Auth, Supabase, R2 uploads, private chat media
 * - Network-First for HTML navigations
 * - Deep-Link Notification Clicks (works both when app is open AND closed!)
 * - Smart Notification Bundling (multiple simultaneous pushes / updates appear
 *   as ONE clean grouped notification instead of notification spam!)
 * - iOS-compatible PNG icons (./icon-192.png) & muted-group filtering
 * ============================================================================ */

'use strict';

const CACHE_VERSION = 'junef-shell-v30-8';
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
  if (d.duelCode) qs.set('n_code', String(d.duelCode));
  if (d.roomCode) qs.set('n_room', String(d.roomCode));
  if (d.eventId) qs.set('n_event', String(d.eventId));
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

  if (data.type === 'SYNC_UPCOMING_EVENTS' && Array.isArray(data.events)) {
    event.waitUntil(saveSwMeta('upcoming_events', { events: data.events, updatedAt: Date.now() }));
    return;
  }

  if (data.type === 'SYNC_MUTED_GROUPS' && Array.isArray(data.mutedGroups)) {
    event.waitUntil(saveSwMeta('muted_groups', { ids: data.mutedGroups }));
    return;
  }

  if (data.type === 'CLEAR_NOTIF_BUNDLE') {
    event.waitUntil(
      (async () => {
        await saveSwMeta('push_bundle', { items: [], updatedAt: Date.now() });
        try {
          const openNotifs = await self.registration.getNotifications();
          openNotifs.forEach((n) => { try { n.close(); } catch (e) {} });
        } catch (e) {}
      })()
    );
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
    icon: (customIcon && /^https?:|^\.\//.test(customIcon)) ? customIcon : './icon-192.png',
    badge: './badge-96.png',
    tag: tag || 'junef-bundle',
    renotify: true,
    vibrate: [160, 70, 160],
    data: mergedData
  };
  return self.registration.showNotification(title || 'Junef', opts);
}

// Bundles multiple closed-app notifications into ONE clean summary notification!
async function showBundledNotificationInSW(incomingItems) {
  if (!Array.isArray(incomingItems) || !incomingItems.length) return;
  const now = Date.now();
  const prev = (await loadSwMeta('push_bundle')) || { items: [], updatedAt: 0 };
  const activeItems = (now - (prev.updatedAt || 0)) < 20 * 60 * 1000 && Array.isArray(prev.items)
    ? prev.items.slice(-20)
    : [];

  incomingItems.forEach((it) => {
    if (!it) return;
    const dup = activeItems.some((x) =>
      x && x.title === it.title && x.body === it.body && Math.abs((x.ts || 0) - now) < 12000
    );
    if (!dup) activeItems.push(Object.assign({ ts: now }, it));
  });

  await saveSwMeta('push_bundle', { items: activeItems, updatedAt: now });

  if (activeItems.length === 1) {
    const one = activeItems[0];
    const tag = one.groupId ? ('chat-' + one.groupId) : (one.tag || 'junef-bundle');
    return showJunefNotification(one.title, one.body, tag, one.data, './icon-192.png');
  }

  // Close separate stale individual notifications so only 1 clean bundled notification remains!
  try {
    const existing = await self.registration.getNotifications();
    existing.forEach((n) => {
      if (n && n.tag && n.tag !== 'junef-bundle' && !n.tag.startsWith('approval-')) {
        try { n.close(); } catch (e) {}
      }
    });
  } catch (e) {}

  const allSameChat = activeItems.every((x) => x.groupId && x.groupId === activeItems[0].groupId);
  if (allSameChat) {
    const last = activeItems[activeItems.length - 1];
    return showJunefNotification(
      `${last.title || 'Gruppenchat'} (${activeItems.length} neue Nachrichten)`,
      last.body || 'Tippen zum Lesen',
      'chat-' + last.groupId,
      last.data || { view: 'chats', groupId: last.groupId },
      './icon-192.png'
    );
  }

  const counts = new Map();
  activeItems.forEach((it) => {
    const lbl = it.summaryLabel || it.title || 'Update';
    counts.set(lbl, (counts.get(lbl) || 0) + 1);
  });
  const parts = Array.from(counts.entries())
    .slice(0, 3)
    .map(([lbl, cnt]) => (cnt > 1 ? `${cnt}× ${lbl}` : lbl));
  if (counts.size > 3) parts.push('…');

  const primary = activeItems.find((x) => x.groupId) || activeItems[activeItems.length - 1];
  return showJunefNotification(
    `Junef (${activeItems.length} neue Benachrichtigungen)`,
    parts.join(' · '),
    'junef-bundle',
    primary.data || { view: 'home' },
    './icon-192.png'
  );
}

async function resolveGroupMetaInSW(cfg, headers, groupId) {
  const cached = cfg && cfg.groupMeta && groupId && cfg.groupMeta[groupId];
  if (cached && cached.name) return { name: cached.name, icon: './icon-192.png' };
  if (groupId && cfg && cfg.url) {
    try {
      const gRes = await fetch(`${cfg.url}/rest/v1/groups?select=id,name&id=eq.${encodeURIComponent(groupId)}&limit=1`, { headers, cache: 'no-store' });
      if (gRes.ok) {
        const rows = await gRes.json();
        if (Array.isArray(rows) && rows[0] && rows[0].name) {
          return { name: rows[0].name, icon: './icon-192.png' };
        }
      }
    } catch (e) {}
  }
  return { name: 'Gruppenchat', icon: './icon-192.png' };
}

async function checkBackgroundUpdatesInSW() {
  try {
    const cfg = await loadSwMeta('config');
    if (!cfg || !cfg.url || !cfg.key) return;

    const winClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (winClients.some((c) => c.focused || c.visibilityState === 'visible')) return;

    const mutedMeta = (await loadSwMeta('muted_groups')) || { ids: [] };
    const mutedSet = new Set(Array.isArray(mutedMeta.ids) ? mutedMeta.ids : []);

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
    const collected = [];

    // 1. Account Approval / Rejection Notice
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

    // 1b. Admin: New Pending Account Requests
    if (cfg.isAdmin) {
      try {
        const pUrl = `${cfg.url}/rest/v1/profiles?select=id,name,created_at&approval_status=eq.pending&created_at=gt.${encodeURIComponent(sinceIso)}&order=created_at.desc&limit=3`;
        const pRes = await fetch(pUrl, { headers, cache: 'no-store' });
        if (pRes.ok) {
          const pRows = await pRes.json();
          (Array.isArray(pRows) ? pRows : []).forEach((p) => {
            if (!p || !p.id) return;
            collected.push({
              title: 'Neue Account-Anfrage',
              summaryLabel: 'Account-Anfrage',
              body: `${p.name || 'Neues Mitglied'} wartet auf Freigabe`,
              tag: 'junef-pending',
              data: { view: 'profile', action: 'pending' }
            });
          });
        }
      } catch (e) {}
    }

    // 2. New Chat Messages (all collected and bundled cleanly!)
    try {
      const msgUrl = `${cfg.url}/rest/v1/messages?select=id,group_id,sender_name,content,created_at&created_at=gt.${encodeURIComponent(sinceIso)}&order=created_at.desc&limit=10`;
      const msgRes = await fetch(msgUrl, { headers, cache: 'no-store' });
      if (msgRes.ok) {
        const msgs = await msgRes.json();
        if (Array.isArray(msgs)) {
          for (const m of msgs.reverse()) {
            if (!m || !m.id) continue;
            if (m.content && m.content.startsWith('__DELETED__:')) continue;
            if (meName && String(m.sender_name || '').trim().toLowerCase() === meName) continue;
            if (m.group_id && mutedSet.has(m.group_id)) continue;
            if (!cfg.isAdmin && myGroups.length && m.group_id && !myGroups.includes(m.group_id)) continue;
            let preview = m.content || 'Neue Nachricht';
            if (preview.startsWith('__MEDIA__:')) preview = 'Neues Medium / Sprachnachricht';
            else if (preview.startsWith('__JINVITE__:')) preview = 'Neue Spieleinladung';
            else if (preview.startsWith('__RPS__:')) preview = 'Schere-Stein-Papier Runde';
            else if (preview.startsWith('__PRAYER__:')) preview = 'Neues Gebetsanliegen';
            else if (preview.startsWith('__COLLAB__:')) preview = 'Gemeinsame Notiz / Tabelle';
            else if (preview.startsWith('__STICKER__:')) preview = 'Neuer Sticker';
            else if (preview.startsWith('__REPLY__:')) {
              try { preview = JSON.parse(preview.slice(10)).text || 'Neue Antwort'; } catch (e) { preview = 'Neue Antwort'; }
            }
            const grpInfo = await resolveGroupMetaInSW(cfg, headers, m.group_id);
            collected.push({
              groupId: m.group_id || '',
              title: grpInfo.name,
              summaryLabel: grpInfo.name,
              body: `${m.sender_name || 'Mitglied'}: ${preview.slice(0, 85)}`,
              tag: 'chat-' + (m.group_id || m.id),
              data: { view: 'chats', groupId: m.group_id }
            });
          }
        }
      }
    } catch (e) {}

    // 3. New Online Game Duel Requests
    if (meName) {
      try {
        const duelUrl = `${cfg.url}/rest/v1/quiz_duels?select=id,duel_code,challenger_name,opponent_name,mode,created_at&status=eq.pending&created_at=gt.${encodeURIComponent(sinceIso)}&order=created_at.desc&limit=5`;
        const duelRes = await fetch(duelUrl, { headers, cache: 'no-store' });
        if (duelRes.ok) {
          const duels = await duelRes.json();
          const mine = (Array.isArray(duels) ? duels : []).find(
            (d) => d && String(d.opponent_name || '').trim().toLowerCase() === meName
          );
          if (mine) {
            collected.push({
              title: 'Neue Online-Spielanfrage',
              summaryLabel: 'Spielanfrage',
              body: `${mine.challenger_name || 'Jemand'} fordert dich zum Duell heraus!`,
              tag: 'junef-duel',
              data: { view: 'quiz', arena: 'multi', duelId: mine.id, duelCode: mine.duel_code || '' }
            });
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
          collected.push({
            title: 'Neuer Schnell-Chat',
            summaryLabel: 'Schnell-Chat',
            body: `${fresh.sender_name || 'Mitglied'}: ${(fresh.caption || 'Hat einen Moment geteilt').slice(0, 80)}`,
            tag: 'junef-snap',
            data: { view: 'fastchat', snapId: fresh.id }
          });
        }
      }
    } catch (e) {}

    // 5. New Calendar Events (max 2 to avoid bulk-import spam)
    try {
      const evUrl = `${cfg.url}/rest/v1/events?select=id,title,event_date,event_time,source,created_at&created_at=gt.${encodeURIComponent(sinceIso)}&order=created_at.desc&limit=3`;
      const evRes = await fetch(evUrl, { headers, cache: 'no-store' });
      if (evRes.ok) {
        const evs = (await evRes.json()) || [];
        const manualEvs = Array.isArray(evs) ? evs.filter((e) => e && e.source !== 'timetree') : [];
        if (manualEvs.length > 0 && manualEvs.length <= 2) {
          const ev = manualEvs[0];
          collected.push({
            title: 'Neuer Termin im Kalender',
            summaryLabel: 'Neuer Termin',
            body: `${ev.title || 'Termin'}${ev.event_date ? ' (' + ev.event_date + ')' : ''}`,
            tag: 'junef-event',
            data: { view: 'calendar', date: ev.event_date || '' }
          });
        }
      }
    } catch (e) {}

    // 6. V30.7 Timed Notifications when App is Closed:
    //    - 5 hours before: Autofahrer-Anfrage an alle (for askDrivers events)
    //    - 3 hours before: Termin-Erinnerung an alle (for every event)
    try {
      const nowMs = Date.now();
      const timedSent = (await loadSwMeta('timed_ev_notifs')) || {};
      let timedChanged = false;
      const upMeta = (await loadSwMeta('upcoming_events')) || { events: [] };
      const eventPool = Array.isArray(upMeta.events) ? upMeta.events.slice() : [];

      // Also refresh today's/tomorrow's events directly from Supabase if online!
      try {
        const d0 = new Date(nowMs);
        const todayIso = `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, '0')}-${String(d0.getDate()).padStart(2, '0')}`;
        const d1 = new Date(nowMs + 86400000);
        const tomIso = `${d1.getFullYear()}-${String(d1.getMonth() + 1).padStart(2, '0')}-${String(d1.getDate()).padStart(2, '0')}`;
        const qUrl = `${cfg.url}/rest/v1/events?select=id,title,event_date,event_time,location,ask_drivers,group_id&event_date=gte.${todayIso}&event_date=lte.${tomIso}&limit=20`;
        const qRes = await fetch(qUrl, { headers, cache: 'no-store' });
        if (qRes.ok) {
          const rows = await qRes.json();
          (Array.isArray(rows) ? rows : []).forEach((r) => {
            if (!r || !r.id || r.group_id === 'private') return;
            const hasClock = !!(r.event_time && /^\d{1,2}:\d{2}/.test(String(r.event_time).trim()));
            const tStr = hasClock ? String(r.event_time).trim().slice(0, 5).replace(/^(\d):/, '0$1:') : '09:00';
            const sMs = new Date(`${r.event_date}T${tStr}:00`).getTime();
            if (isNaN(sMs)) return;
            const exists = eventPool.some((x) => x && String(x.id) === String(r.id) && x.occDate === r.event_date);
            if (!exists) {
              eventPool.push({
                id: String(r.id),
                title: r.title || 'Termin',
                occDate: r.event_date,
                startMs: sMs,
                timeStr: tStr,
                hasClock,
                location: r.location || 'Jugendetage',
                askDrivers: !!r.ask_drivers,
                groupId: r.group_id || 'public'
              });
            }
          });
        }
      } catch (e) {}

      for (const ev of eventPool) {
        if (!ev || !ev.id || !ev.startMs) continue;
        if (ev.groupId && ev.groupId !== 'public' && ev.groupId !== 'g_all' && !cfg.isAdmin && myGroups.length && !myGroups.includes(ev.groupId)) {
          continue;
        }
        const diffMs = Number(ev.startMs) - nowMs;
        const tLbl = ev.hasClock ? `${ev.timeStr} Uhr` : 'heute';

        // 5-hour Autofahrer-Anfrage
        const k5 = `drv5h_${ev.id}_${ev.occDate}`;
        if (ev.askDrivers && diffMs <= 5 * 3600 * 1000 && diffMs >= -15 * 60 * 1000 && !timedSent[k5]) {
          timedSent[k5] = nowMs;
          timedChanged = true;
          collected.push({
            title: `Autofahrer-Anfrage · ${ev.title}`,
            summaryLabel: `Fahrdienst: ${ev.title}`,
            body: `Heute um ${tLbl}${ev.location ? ' · ' + ev.location : ''}: Bist du Autofahrer und fährst hin?`,
            tag: 'junef-drv5h-' + ev.id,
            data: { view: 'drivers', action: 'driver_offer', eventId: String(ev.id), date: ev.occDate }
          });
        }

        // 3-hour Termin-Erinnerung
        const k3 = `ev3h_${ev.id}_${ev.occDate}`;
        if (diffMs <= 3 * 3600 * 1000 && diffMs >= -15 * 60 * 1000 && !timedSent[k3]) {
          timedSent[k3] = nowMs;
          timedChanged = true;
          collected.push({
            title: `Termin in Kürze: ${ev.title}`,
            summaryLabel: ev.title,
            body: `Heute um ${tLbl}${ev.location ? ' · ' + ev.location : ''} — gleich geht's los!`,
            tag: 'junef-ev3h-' + ev.id,
            data: { view: 'calendar', eventId: String(ev.id), date: ev.occDate }
          });
        }
      }

      if (timedChanged) {
        // Keep only recent 14 days in SW cache
        const cleanSent = {};
        Object.keys(timedSent).forEach((k) => {
          if (nowMs - Number(timedSent[k] || 0) < 14 * 86400 * 1000) cleanSent[k] = timedSent[k];
        });
        await saveSwMeta('timed_ev_notifs', cleanSent);
      }
    } catch (e) {}

    if (collected.length) {
      await showBundledNotificationInSW(collected);
    }

    await saveSwMeta('last_check', { since: new Date().toISOString() });
  } catch (e) {}
}

self.addEventListener('push', (event) => {
  let payload = { title: 'Junef', body: 'Neue Aktivität in Junef.', tag: 'junef-bundle', view: 'home' };
  if (event.data) {
    try {
      payload = Object.assign(payload, event.data.json());
    } catch {
      payload.body = event.data.text() || payload.body;
    }
  }

  event.waitUntil(
    (async () => {
      // Respect muted groups & skip system notification if user already has app open in foreground!
      const mutedMeta = (await loadSwMeta('muted_groups')) || { ids: [] };
      const mutedSet = new Set(Array.isArray(mutedMeta.ids) ? mutedMeta.ids : []);
      if (payload.groupId && mutedSet.has(payload.groupId)) return;

      const winClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const appVisible = winClients.some((c) => c.focused || c.visibilityState === 'visible');
      const isTestPush = /test|funktioniert/i.test(String(payload.title || ''));
      if (appVisible && !isTestPush) return;

      const pData = (payload.data && typeof payload.data === 'object') ? payload.data : {};
      const mergedP = Object.assign({}, pData, payload);
      const pushTitle = mergedP.groupName || mergedP.chatName || mergedP.title || 'Junef';
      const navData = {
        view: mergedP.view || (mergedP.groupId ? 'chats' : ((mergedP.duelId || mergedP.duelCode || mergedP.roomCode || mergedP.arena) ? 'quiz' : (mergedP.snapId ? 'fastchat' : (mergedP.date ? 'calendar' : 'home')))),
        groupId: mergedP.groupId || mergedP.group_id || '',
        date: mergedP.date || mergedP.event_date || '',
        arena: mergedP.arena || ((mergedP.duelId || mergedP.duelCode) ? 'multi' : (mergedP.roomCode ? 'jerusalem' : '')),
        snapId: mergedP.snapId || mergedP.snap_id || '',
        action: mergedP.action || '',
        subTab: mergedP.subTab || '',
        duelId: mergedP.duelId || mergedP.duel_id || '',
        duelCode: mergedP.duelCode || mergedP.duel_code || '',
        roomCode: mergedP.roomCode || mergedP.room_code || '',
        eventId: mergedP.eventId || mergedP.event_id || ''
      };

      await showBundledNotificationInSW([{
        groupId: payload.groupId || '',
        title: pushTitle,
        summaryLabel: pushTitle,
        body: payload.body || 'Neue Aktivität in Junef',
        tag: payload.groupId ? ('chat-' + payload.groupId) : (payload.tag || 'junef-bundle'),
        data: navData
      }]);
    })()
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
  const relUrl = buildDeepLinkUrl(data);
  const absUrl = new URL(relUrl, self.registration.scope).href;
  event.waitUntil(
    (async () => {
      await saveSwMeta('push_bundle', { items: [], updatedAt: Date.now() });
      // Persist pending deep link in META_CACHE so iOS PWA ALWAYS teleports on wake even if postMessage is dropped!
      await saveSwMeta('pending_deeplink', { data, ts: Date.now() });
      const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clientList) {
        if ('focus' in client) {
          try { await client.focus(); } catch (e) {}
          try { client.postMessage({ type: 'NAVIGATE_FROM_NOTIF', data }); } catch (e) {}
          setTimeout(() => {
            try { client.postMessage({ type: 'NAVIGATE_FROM_NOTIF', data }); } catch (e) {}
          }, 350);
          return;
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(absUrl);
    })()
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
// Junef SW v30.8
