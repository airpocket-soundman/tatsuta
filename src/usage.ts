// Subscription limits, read from xangi's GET /api/usage. xangi owns the credentials and the probing;
// this only narrows its answer to the two accounts and two windows the screens show.
export type Window = { utilization: number; resetsAt: string | null } | null;
export type Limits = { fiveHour: Window; sevenDay: Window; fetchedAt: string | null; message?: string };
export type Usage = { claude: Limits; codex: Limits };

// xangi caches for 30 seconds and probes the CLIs after that. The notice check asks every minute, so cache longer.
const MIN_INTERVAL_MS = 180_000;

function limits(body: any, providerId: string, groupId: string): Limits {
  const provider = body.providers.find((p: any) => p?.id === providerId);
  const groups: any[] = provider?.groups ?? [];
  const group = groups.find(g => g?.id === groupId) ?? groups[0];
  if (!group) return { fiveHour: null, sevenDay: null, fetchedAt: null, message: 'xangiが利用枠を取得できません' };
  // The account-wide window is listed before per-model ones of the same length.
  const pick = (minutes: number): Window => {
    const found = group.windows?.find((w: any) => w?.windowDurationMins === minutes);
    if (typeof found?.usedPercent !== 'number') return null;
    return { utilization: found.usedPercent, resetsAt: typeof found.resetsAt === 'number' ? new Date(found.resetsAt * 1000).toISOString() : null };
  };
  return { fiveHour: pick(300), sevenDay: pick(10_080), fetchedAt: provider.sourceUpdatedAt ?? null };
}

/** Returns a reader that resolves to null while xangi cannot be reached. */
export function xangiUsage(base: string, { fetcher = fetch, now = Date.now } = {}) {
  let cached: Promise<Usage | null> | undefined, next = 0;
  async function read(): Promise<Usage | null> {
    try {
      const res = await fetcher(new URL('/api/usage', base), { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) return null;
      const body: any = await res.json();
      if (!Array.isArray(body?.providers)) return null;
      return { claude: limits(body, 'claude-code', 'claude'), codex: limits(body, 'codex', 'codex') };
    } catch { return null; }
  }
  // Failures are cached too, so an outage is not retried on every screen.
  return () => {
    if (!cached || now() >= next) { next = now() + MIN_INTERVAL_MS; cached = read(); }
    return cached;
  };
}
