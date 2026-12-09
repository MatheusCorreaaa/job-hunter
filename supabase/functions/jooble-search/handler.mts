type Query = { keywords: string; location: string };
type Job = { url: string; title: string; company: string };
type Issue = "jooble-unconfigured" | "jooble-credentials" | "jooble-service" | "timeout" | "http-429" | "LISTING_FORMAT";
type Result = { jobs: Job[] } | { issue: Issue };

type Dependencies = {
  key: string;
  authenticate: (token: string) => Promise<string | null>;
  reserve: (userId: string, count: number) => Promise<number>;
  fetcher?: typeof fetch;
};

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function field(value: unknown, limit: number) {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}

function isQuery(value: unknown): value is Query {
  if (!value || typeof value !== "object") return false;
  const { keywords, location } = value as Query;
  return Boolean(field(keywords, 240) && keywords.length <= 240 &&
    field(location, 100) && location.length <= 100);
}

function candidate(value: unknown): Job | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const title = field(row.title, 200);
  if (!title || typeof row.link !== "string" || row.link.length > 2048) return null;
  try {
    const link = new URL(row.link);
    if (link.protocol !== "https:" || link.hostname !== "br.jooble.org" ||
        link.port || link.username || link.password || !/^\/(?:jdp|desc)\/-?\d+\/?$/.test(link.pathname)) return null;
    return { title, url: link.href, company: field(row.company, 160) };
  } catch {
    return null;
  }
}

export function createJoobleHandler({key, authenticate, reserve, fetcher = fetch}: Dependencies) {
  const endpoint = "https://br.jooble.org/api/" + encodeURIComponent(key);

  async function search(query: Query): Promise<Result> {
    const signal = AbortSignal.timeout(7000);
    try {
      const response = await fetcher(endpoint, {
        method: "POST",
        redirect: "error",
        signal,
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ keywords: query.keywords.trim(), location: query.location.trim(), page: 1, ResultOnPage: 12 }),
      });
      if (response.status === 429) return { issue: "http-429" };
      if (response.status === 403) return { issue: "jooble-credentials" };
      if (!response.ok) return { issue: "jooble-service" };
      const data = await response.json().catch(() => null);
      if (!Array.isArray(data?.jobs)) return { issue: "LISTING_FORMAT" };
      const jobs = data.jobs.slice(0, 12).map(candidate).filter((job: Job | null): job is Job => job !== null);
      return data.jobs.length && !jobs.length ? { issue: "LISTING_FORMAT" } : { jobs };
    } catch {
      return { issue: signal.aborted ? "timeout" : "jooble-service" };
    }
  }

  return async (request: Request) => {
    if (request.method !== "POST") return json({ error: "method" }, 405);
    const token = request.headers.get("Authorization")?.match(/^Bearer (\S+)$/i)?.[1];
    if (!token) return json({ error: "unauthorized" }, 401);
    try {
      const user = await authenticate(token);
      if (!user) return json({ error: "unauthorized" }, 401);
      const body = await request.json().catch(() => null);
      const queries = body?.queries;
      if (!Array.isArray(queries) || !queries.length || queries.length > 4 || !queries.every(isQuery)) {
        return json({ error: "invalid-queries" }, 400);
      }
      if (!key) return json({ results: queries.map(() => ({ issue: "jooble-unconfigured" })) });
      const allowed = await reserve(user, queries.length);
      const results = await Promise.all(queries.map((query, index) =>
        index < allowed ? search(query) : { issue: "http-429" }
      ));
      return json({ results });
    } catch {
      return json({ error: "unavailable" }, 503);
    }
  };
}
