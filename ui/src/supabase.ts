import { createClient } from '@supabase/supabase-js';
import type { Database } from './types';

function createMonitoringClient(url: string, publishableKey: string) {
  return createClient<Database, 'monitoring'>(url, publishableKey, {
    db: { schema: 'monitoring' },
    // Read-only dashboard with no sign-in: nothing to persist, and no session in localStorage.
    auth: { persistSession: false },
  });
}

export type MonitoringClient = ReturnType<typeof createMonitoringClient>;

export type ClientConfig =
  | { ok: true; client: MonitoringClient }
  | { ok: false; missing: string[] };

/** Builds the client from the VITE_* variables, or lists what is missing so the page can say so. */
export function clientFromEnv(env: ImportMetaEnv): ClientConfig {
  const url = env.VITE_SUPABASE_URL?.trim();
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
  const missing = [
    ...(url ? [] : ['VITE_SUPABASE_URL']),
    ...(key ? [] : ['VITE_SUPABASE_PUBLISHABLE_KEY']),
  ];
  if (!url || !key) {
    return { ok: false, missing };
  }
  return { ok: true, client: createMonitoringClient(url, key) };
}
