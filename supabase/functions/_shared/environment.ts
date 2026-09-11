/** Supabase supplies these credentials; never build their values into a bundle. */
export function requiredEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing server environment variable: ${name}`);
  return value;
}

export function storeConfig(signal?: AbortSignal) {
  return {
    url: requiredEnv('SUPABASE_URL'),
    serviceKey: requiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
    anonKey: requiredEnv('SUPABASE_ANON_KEY'),
    abortSignal: signal,
  };
}
