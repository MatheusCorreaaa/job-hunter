import { createClient } from "@supabase/supabase-js";
import { createJoobleHandler } from "./handler.mts";

const client = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve(createJoobleHandler({
  key: Deno.env.get("JOOBLE_API_KEY")?.trim() ?? "",
  async authenticate(token) {
    const { data, error } = await client.auth.getUser(token);
    if (error || !data.user || data.user.is_anonymous) return null;
    return data.user.id;
  },
  async reserve(userId, count) {
    const { data, error } = await client.rpc("reserve_jooble_requests", { p_user_id: userId, p_requested: count });
    if (error || !Number.isInteger(data)) throw new Error("Jooble quota unavailable");
    return data;
  },
}));
