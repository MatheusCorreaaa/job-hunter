import { createClient } from "@supabase/supabase-js";
import { createIngestHandler, type Credentials, type Store } from "./handler.mts";

const url = Deno.env.get("SUPABASE_URL");
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const client = url && serviceKey ? createClient(url, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
}) : null;

const store: Store | null = client && {
  async recentUrls(userId, since, offset, size) {
    const { data, error } = await client.from("muse_jobs").select("source_url")
      .eq("user_id", userId).gte("published_at", since).order("source_url")
      .range(offset, offset + size - 1);
    if (error) throw error;
    return data.map((row) => row.source_url);
  },
  async upsertJobs(userId, jobs) {
    const { data, error } = await client.rpc("ingest_muse_jobs", {
      p_user_id: userId,
      p_jobs: jobs,
    }).single<{ inserted: number; updated: number }>();
    if (error) throw error;
    return data;
  },
};

Deno.serve(createIngestHandler({
  secret: Deno.env.get("MUSE_INGEST_SECRET") ?? "",
  owner: Deno.env.get("MUSE_INGEST_USER_ID") ?? "",
  readCredentials: client ? async () => {
    const { data, error } = await client.rpc("read_muse_ingest_credentials").maybeSingle<Credentials>();
    if (error) throw error;
    return data;
  } : undefined,
  store,
}));
