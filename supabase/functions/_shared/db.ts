import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { HttpError } from "./http.ts";

// Every query runs with the caller's JWT so Postgres RLS, not this code, decides what is readable.
// No service-role key is used anywhere in these functions.
export function userClient(req: Request): SupabaseClient {
  const authorization = req.headers.get("Authorization");
  if (!authorization) throw new HttpError(401, "Sign-in required. Reload the page.");
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false },
  });
}

export type Recipient = { id: string; name: string; role: string; org: string; is_external: boolean };

export async function loadRecipient(db: SupabaseClient, recipientId: string): Promise<Recipient> {
  const { data, error } = await db
    .from("people")
    .select("id, name, role, org, is_external")
    .eq("id", recipientId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(404, "Recipient not found. Reload the page and try again.");
  return data;
}

export async function rpc<T>(db: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T[]> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw error;
  return data ?? [];
}
