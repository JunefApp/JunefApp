// Supabase Edge Function: send-push (index.ts)
// Sendet echte Web-Push-Benachrichtigungen an geschlossene iPhones (iOS 16.4+ PWA) & Android-Handys!
//
// Einmalige Einrichtung in Supabase (kostenlos, ~3 Min.):
// 1. VAPID-Schlüsselpaar erzeugen (lokal oder via npx web-push generate-vapid-keys)
// 2. In Supabase Dashboard -> Edge Functions -> Secrets setzen:
//    - VAPID_PUBLIC_KEY  = <dein Public Key>
//    - VAPID_PRIVATE_KEY = <dein Private Key>
//    - VAPID_SUBJECT     = mailto:admin@junef.de
// 3. Neue Edge Function namens "send-push" erstellen & diesen Code einfügen -> Deploy
// 4. In der Junef-App (Profil -> Admin: Server-Verbindung) den VAPID Public Key eintragen & speichern!

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const vapidPublic = Deno.env.get('VAPID_PUBLIC_KEY') || '';
    const vapidPrivate = Deno.env.get('VAPID_PRIVATE_KEY') || '';
    const vapidSubject = Deno.env.get('VAPID_SUBJECT') || 'mailto:admin@junef.de';

    if (!vapidPublic || !vapidPrivate) {
      return new Response(
        JSON.stringify({ ok: false, error: 'VAPID Secrets fehlen in Supabase Edge Function Secrets.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    webpush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate);

    const body = await req.json();
    const {
      scope = 'all',            // 'all' | 'group' | 'user' | 'admins'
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
    } = body || {};

    const sb = createClient(supabaseUrl, serviceRoleKey);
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
      view,
      groupId,
      date,
      arena,
      snapId,
      action,
      subTab,
      duelId
    });

    let sent = 0;
    let removed = 0;

    for (const row of rows || []) {
      if (!row || !row.value) continue;
      let rec: any;
      try {
        rec = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
      } catch {
        continue;
      }
      if (!rec || !rec.subscription || !rec.subscription.endpoint) continue;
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
        await webpush.sendNotification(rec.subscription, pushPayload);
        sent++;
      } catch (err: any) {
        const code = err && (err.statusCode || err.status);
        if (code === 404 || code === 410) {
          await sb.from('app_settings').delete().eq('key', row.key);
          removed++;
        }
      }
    }

    return new Response(
      JSON.stringify({ ok: true, sent, removed }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (err: any) {
    return new Response(
      JSON.stringify({ ok: false, error: String(err?.message || err) }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
