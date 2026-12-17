// Supabase Edge Function: send-push (v28.6)
// Sendet echte Web-Push-Benachrichtigungen an geschlossene iPhones (iOS 16.4+ Home-Bildschirm) & Samsung/Android-Handys!
// Unterstützt:
//   A) Direkte Aufrufe aus der Junef-App (Chat, Kalender, Schnell-Chat, Duelle, Test-Push)
//   B) Supabase Database Webhooks (INSERT auf messages, events, fast_chats, quiz_duels, profiles)

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function cleanPreview(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return 'Neue Nachricht';
  if (s.startsWith('__DELETED__:')) return '';
  if (s.startsWith('__MEDIA__:')) return 'Neues Medium / Sprachnachricht';
  if (s.startsWith('__JINVITE__:')) return 'Neue Spieleinladung';
  if (s.startsWith('__RPS__:')) return 'Schere-Stein-Papier Runde';
  if (s.startsWith('__PRAYER__:')) return 'Neues Gebetsanliegen';
  if (s.startsWith('__COLLAB__:')) return 'Gemeinsame Notiz / Tabelle';
  if (s.startsWith('__STICKER__:')) return 'Neuer Sticker / GIF';
  if (s.startsWith('__REPLY__:')) {
    try { return JSON.parse(s.slice(10)).text || 'Neue Antwort'; } catch { return 'Neue Antwort'; }
  }
  return s.slice(0, 100);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
    const vapidPublic = (Deno.env.get('VAPID_PUBLIC_KEY') || '').trim();
    const vapidPrivate = (Deno.env.get('VAPID_PRIVATE_KEY') || '').trim();
    const vapidSubject = (Deno.env.get('VAPID_SUBJECT') || 'mailto:admin@junef.de').trim();

    if (!vapidPublic || !vapidPrivate) {
      return new Response(
        JSON.stringify({ ok: false, error: 'VAPID_PUBLIC_KEY oder VAPID_PRIVATE_KEY fehlt in Supabase Edge Function Secrets.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    webpush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate);
    const sb = createClient(supabaseUrl, serviceRoleKey);
    const rawBody = await req.json();

    // Normalize either direct client call OR Supabase Database Webhook payload
    let cfg: any = rawBody || {};
    if (rawBody && rawBody.type === 'INSERT' && rawBody.table && rawBody.record) {
      const r = rawBody.record;
      if (rawBody.table === 'messages') {
        const preview = cleanPreview(r.content || '');
        if (!preview) {
          return new Response(JSON.stringify({ ok: true, sent: 0, skipped: 'deleted' }), {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
        let gName = 'Gruppenchat';
        if (r.group_id) {
          const { data: g } = await sb.from('groups').select('name').eq('id', r.group_id).maybeSingle();
          if (g && g.name) gName = g.name;
        }
        cfg = {
          scope: 'group',
          groupId: r.group_id || '',
          groupName: gName,
          senderId: r.sender_id || '',
          senderName: r.sender_name || '',
          title: gName,
          body: `${r.sender_name || 'Mitglied'}: ${preview}`,
          view: 'chats'
        };
      } else if (rawBody.table === 'events') {
        cfg = {
          scope: r.group_id ? 'group' : 'all',
          groupId: r.group_id || '',
          senderId: r.creator_id || '',
          title: 'Neuer Termin im Kalender',
          body: `${r.title || 'Termin'}${r.event_date ? ' (' + r.event_date + ')' : ''}`,
          view: 'calendar',
          date: r.event_date || ''
        };
      } else if (rawBody.table === 'fast_chats') {
        cfg = {
          scope: 'all',
          senderId: r.sender_id || '',
          title: 'Neuer Schnell-Chat Beitrag',
          body: `${r.sender_name || 'Mitglied'}: ${(r.caption || 'Hat einen Moment geteilt').slice(0, 80)}`,
          view: 'fastchat',
          snapId: r.id || ''
        };
      } else if (rawBody.table === 'quiz_duels') {
        cfg = {
          scope: 'user',
          targetUserNames: r.opponent_name ? [r.opponent_name] : [],
          title: 'Neue Online-Spielanfrage',
          body: `${r.challenger_name || 'Jemand'} fordert dich zum Duell heraus!`,
          view: 'quiz',
          arena: 'multi',
          duelId: r.id || ''
        };
      } else if (rawBody.table === 'profiles' && r.approval_status === 'pending') {
        cfg = {
          scope: 'admins',
          title: 'Neue Account-Anfrage',
          body: `${r.name || 'Neues Mitglied'} wartet auf Freigabe.`,
          view: 'profile',
          action: 'pending'
        };
      }
    }

    const {
      scope = 'all',
      groupId = '',
      groupName = '',
      targetUserIds = [],
      targetUserNames = [],
      senderId = '',
      includeSender = false,
      title = 'Junef',
      body: msgBody = 'Neue Aktivität in Junef',
      view = 'home',
      date = '',
      arena = '',
      snapId = '',
      action = '',
      subTab = '',
      duelId = ''
    } = cfg;

    const { data: rows, error } = await sb
      .from('app_settings')
      .select('key, value')
      .like('key', 'push_sub_%');

    if (error) throw error;

    const targetIdsSet = new Set((targetUserIds || []).map((x: string) => String(x)));
    const targetNamesSet = new Set((targetUserNames || []).map((x: string) => String(x).trim().toLowerCase()));

    const pushPayload = JSON.stringify({
      title,
      groupName,
      body: msgBody,
      icon: './icon-192.png',
      view,
      groupId,
      date,
      arena,
      snapId,
      action,
      subTab,
      duelId
    });

    const seenEndpoints = new Set<string>();
    let totalSubs = 0;
    let sent = 0;
    let failed = 0;
    let removed = 0;
    const errors: string[] = [];

    for (const row of rows || []) {
      if (!row || !row.value) continue;
      let rec: any;
      try {
        rec = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
      } catch {
        continue;
      }
      const ep = rec && rec.subscription && rec.subscription.endpoint;
      if (!ep || seenEndpoints.has(ep)) continue;
      seenEndpoints.add(ep);
      totalSubs++;

      if (!includeSender && senderId && String(rec.userId) === String(senderId)) continue;

      let match = false;
      if (scope === 'all') {
        match = true;
      } else if (scope === 'admins') {
        match = !!rec.isAdmin;
      } else if (scope === 'group') {
        const gList = Array.isArray(rec.groups) ? rec.groups : [];
        match = !groupId || gList.includes(groupId) || !!rec.isAdmin;
      } else if (scope === 'user') {
        match = targetIdsSet.has(String(rec.userId || '')) ||
                targetNamesSet.has(String(rec.userName || '').trim().toLowerCase());
      }
      if (!match) continue;

      try {
        await webpush.sendNotification(rec.subscription, pushPayload, { TTL: 86400, urgency: 'high' });
        sent++;
      } catch (err: any) {
        failed++;
        const code = err && (err.statusCode || err.status);
        if (code === 404 || code === 410) {
          await sb.from('app_settings').delete().eq('key', row.key);
          removed++;
        } else if (errors.length < 3) {
          errors.push(`${code || 'ERR'}: ${String(err?.body || err?.message || err).slice(0, 90)}`);
        }
      }
    }

    return new Response(
      JSON.stringify({ ok: true, sent, failed, removed, totalSubs, errors }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (err: any) {
    return new Response(
      JSON.stringify({ ok: false, error: String(err?.message || err) }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
