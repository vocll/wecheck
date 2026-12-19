import { createClient } from '@supabase/supabase-js';

let clientPromise = null;

async function resolvePublicConfig() {
  const buildUrl = typeof __SUPABASE_URL__ !== 'undefined' ? __SUPABASE_URL__ : '';
  const buildKey =
    typeof __SUPABASE_PUBLISHABLE_KEY__ !== 'undefined' ? __SUPABASE_PUBLISHABLE_KEY__ : '';

  if (buildUrl && buildKey) {
    return { supabaseUrl: buildUrl, supabasePublishableKey: buildKey };
  }

  const response = await fetch('/config.json', { cache: 'no-store' });
  const config = await response.json().catch(() => ({}));
  if (!response.ok || !config.supabaseUrl || !config.supabasePublishableKey) {
    throw new Error(
      config.error ||
        'Supabase configuration missing. Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY.',
    );
  }
  return config;
}

export async function getSupabaseClient() {
  if (clientPromise) return clientPromise;

  clientPromise = (async () => {
    const config = await resolvePublicConfig();

    return createClient(config.supabaseUrl, config.supabasePublishableKey, {
      auth: {
        flowType: 'pkce',
        detectSessionInUrl: true,
        persistSession: true,
        autoRefreshToken: true,
      },
    });
  })();

  return clientPromise;
}
