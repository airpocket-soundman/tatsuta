// The shared browser belongs to xangi's `xangi-browser` extension. Tatsuta keeps no engine of its own:
// these calls only forward what the person does on the Tatsuta screen to the extension's user API.
// xangi's proxy always marks them as the user. The agent reaches the same browser from its own run with
// `xangi tool extension_request`, which is marked as the agent, so the ownership boundary stays in xangi.
const service = '/api/extensions/xangi-browser/service/api/user/';

export const browserPaths = ['open', 'pointer', 'action', 'control', 'close'];

export async function xangiBrowser(base: string, path: string, body?: unknown): Promise<{ status: number; value: unknown }> {
  const unavailable = (detail: string) => ({ status: 502, value: { error: `xangiの「Xangi Browser」拡張に接続できません。起動しているか確認してください（${detail}）` } });
  try {
    const res = await fetch(new URL(service + path, base), {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const value: any = await res.json();
    if (res.status >= 500) return unavailable(String(value?.error ?? res.status).slice(0, 200));
    return { status: res.status, value };
  } catch (error) { return unavailable(error instanceof Error ? error.message.slice(0, 200) : String(error)); }
}
