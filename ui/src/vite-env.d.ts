/// <reference types="vite/client" />

// Only these two values reach the browser bundle. Both are public by design (the publishable key only grants
// what 004, 005 and 006 grant to anon). Optional, because a missing .env must produce an on-screen message, not a
// crash.
interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
