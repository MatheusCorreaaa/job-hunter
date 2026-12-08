import { createHash, timingSafeEqual } from "node:crypto";

const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const SECRET = /^[\da-f]{64}$/;
const TYPES = new Set([
  "Estágio", "Júnior", "Trainee", "Jovem aprendiz", "Analista", "Pleno", "Sênior", "Outro",
]);
const MODES = new Set(["Remoto", "Híbrido", "Presencial"]);
const DAY = 86_400_000;
const MAX_BODY = 1024 * 1024;
const PAGE_SIZE = 1000;
const encoder = new TextEncoder();
const TRACKING = /^(utm_|ref$|refId$|trackingId$|position$|pageNum$|jobBoardSource$|source$|fbclid$|gclid$|gh_src$|trk$)/i;

function publicUrl(input: unknown): URL | null {
  if (typeof input !== "string" || !input.length || input.length > 2048) return null;
  try {
    const address = new URL(input);
    const host = address.hostname;
    if (address.protocol !== "https:" || address.username || address.password || address.port ||
        !host.includes(".") || host.endsWith(".") ||
        /^(?:\d+\.)+\d+$|:|\.(?:local|internal|localhost|test|invalid|onion)$/.test(host)) return null;
    return address;
  } catch {
    return null;
  }
}

function canonical(address: URL): string {
  address.hash = "";
  for (const key of [...address.searchParams.keys()]) {
    if (TRACKING.test(key)) address.searchParams.delete(key);
  }
  address.searchParams.sort();
  address.pathname = address.pathname.replace(/\/+$/, "") || "/";
  return address.href;
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.replaceAll("\u0000", "").trim().slice(0, max) : "";
}

function lines(value: unknown, limit: number): string[] {
  return Array.isArray(value) ? value.map((item) => text(item, 500)).filter(Boolean).slice(0, limit) : [];
}

function date(value: unknown): number {
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return NaN;
  const day = value.slice(0, 10);
  const parsed = new Date(day + "T00:00:00Z");
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) return NaN;
  return Date.parse(value.length === 10 ? value + "T23:59:59-03:00" : value);
}

function validateJob(value: unknown, now: number) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "vaga inválida";
  const job = value as Record<string, unknown>;
  const original = publicUrl(job.source_url);
  if (!original) return "source_url inválida";
  const apply = publicUrl(job.apply_url ?? job.source_url);
  if (!apply) return "apply_url inválida";
  const title = text(job.title, 200);
  if (!title) return "title vazio";
  if (typeof job.type !== "string" || !TYPES.has(job.type)) return "type inválido";
  if (typeof job.mode !== "string" || !MODES.has(job.mode)) return "mode inválido";
  const location = text(job.location, 200);
  const city = text(job.city, 120);
  const state = text(job.state, 120);
  if (job.mode === "Remoto" ? !location : !location && !city) return "location ausente";
  const published = date(job.published_at);
  if (!Number.isFinite(published) || published < now - 30 * DAY || published > now + DAY) {
    return "published_at fora da janela de 30 dias";
  }
  const deadline = job.valid_through == null ? null : date(job.valid_through);
  if (deadline !== null && (!Number.isFinite(deadline) || deadline < now || deadline < published)) {
    return "valid_through inválida ou encerrada";
  }
  const score = typeof job.score === "number" && Number.isInteger(job.score) && job.score >= 0 && job.score <= 99
    ? job.score : null;
  return {
    source_url: canonical(original),
    apply_url: apply.href,
    title,
    company: text(job.company, 200) || "Empresa não informada",
    type: job.type,
    mode: job.mode,
    location,
    city,
    state,
    published_at: new Date(published).toISOString(),
    valid_through: deadline === null ? null : new Date(deadline).toISOString(),
    required: lines(job.required, 24),
    preferred: lines(job.preferred, 18),
    description: text(job.description, 5000),
    score,
    reason: text(job.reason, 1000),
  };
}

type Job = Exclude<ReturnType<typeof validateJob>, string>;
export type Store = {
  recentUrls(userId: string, since: string, offset: number, size: number): Promise<string[]>;
  upsertJobs(userId: string, jobs: Job[]): Promise<{ inserted: number; updated: number }>;
};
export type Credentials = { user_id: string; secret_hash: string };

function hashSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

async function readBody(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new SyntaxError();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        await reader.cancel();
        throw new RangeError();
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    reader.releaseLock();
  }
}

export function createIngestHandler({ secret, owner, readCredentials, store, clock = Date.now }: {
  secret: string;
  owner: string;
  readCredentials?: () => Promise<Credentials | null>;
  store: Store | null;
  clock?: () => number;
}) {
  const configured = SECRET.test(secret) && UUID.test(owner)
    ? { user_id: owner, secret_hash: hashSecret(secret) } : null;

  return async (request: Request): Promise<Response> => {
    if ((!configured && !readCredentials) || !store) return json({ error: "Ponte Muse indisponível" }, 503);
    const provided = request.headers.get("x-muse-secret") ?? "";
    if (!SECRET.test(provided)) return json({ error: "Credencial inválida" }, 401);
    const credentials = configured ?? await readCredentials?.().catch(() => null);
    if (!credentials || !UUID.test(credentials.user_id) || !SECRET.test(credentials.secret_hash)) {
      return json({ error: "Ponte Muse indisponível" }, 503);
    }
    if (!timingSafeEqual(encoder.encode(hashSecret(provided)), encoder.encode(credentials.secret_hash))) {
      return json({ error: "Credencial inválida" }, 401);
    }
    const userId = credentials.user_id.toLowerCase();

    const checkRecipient = (id: unknown) =>
      typeof id !== "string" || !UUID.test(id) ? json({ error: "user_id inválido" }, 400) :
      id.toLowerCase() !== userId ? json({ error: "Conta fora da configuração da ponte" }, 403) : null;

    const now = clock();
    try {
      if (request.method === "GET") {
        const params = new URL(request.url).searchParams;
        const denied = checkRecipient(params.get("user_id"));
        if (denied) return denied;

        const pageOffset = params.get("offset") ?? "0";
        if (!/^\d{1,6}$/.test(pageOffset)) return json({ error: "offset inválido" }, 400);
        const offset = Number(pageOffset);
        const since = new Date(now - 30 * DAY).toISOString();
        const urls = await store.recentUrls(userId, since, offset, PAGE_SIZE);
        return json({ source_urls: urls, next_offset: urls.length === PAGE_SIZE ? offset + PAGE_SIZE : null });
      }

      if (request.method !== "POST") return json({ error: "Método indisponível" }, 405);
      if (Number(request.headers.get("content-length")) > MAX_BODY) return json({ error: "Lote muito grande" }, 413);
      let body: unknown;
      try { body = await readBody(request); }
      catch (error) {
        return error instanceof RangeError
          ? json({ error: "Lote muito grande" }, 413)
          : json({ error: "JSON inválido" }, 400);
      }

      if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Corpo inválido" }, 400);
      const { user_id, jobs } = body as Record<string, unknown>;
      const denied = checkRecipient(user_id);
      if (denied) return denied;
      if (!Array.isArray(jobs) || !jobs.length || jobs.length > 50) {
        return json({ error: "jobs deve ter entre 1 e 50 itens" }, 400);
      }

      const valid = new Map<string, Job>();
      const errors: string[] = [];
      jobs.forEach((raw, index) => {
        const result = validateJob(raw, now);
        if (typeof result === "string") errors.push(`Vaga ${index + 1}: ${result}`);
        else valid.set(result.source_url, result);
      });

      const counts = valid.size
        ? await store.upsertJobs(userId, [...valid.values()])
        : { inserted: 0, updated: 0 };
      return json({ ...counts, skipped: jobs.length - valid.size, errors });
    } catch {
      return json({ error: "Falha ao consultar ou registrar vagas" }, 500);
    }
  };
}
