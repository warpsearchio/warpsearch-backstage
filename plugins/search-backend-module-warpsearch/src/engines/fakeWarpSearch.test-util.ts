/** An in-memory stand-in for the API routes the module uses. */
export class FakeWarpSearch {
  readonly docs = new Map<string, Record<string, any>>();
  readonly requests: Array<{ method: string; path: string; body?: any }> = [];
  exists = true;
  /** Each entry fails one request whose path ends with `path`. */
  failures: Array<{ path: string; status: number }> = [];
  searchResponse: object = { total: 0, hits: [] };

  readonly fetch = async (input: any, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    this.requests.push({ method, path: url.pathname, body });
    const failure = this.failures.findIndex(f => url.pathname.endsWith(f.path));
    if (failure >= 0) {
      return json({}, this.failures.splice(failure, 1)[0].status);
    }

    if (url.pathname.startsWith('/v1/search/')) {
      return this.exists
        ? json(this.searchResponse)
        : json({ code: 'not_found', detail: 'no such collection' }, 404);
    }
    const [, , , , ...rest] = url.pathname.split('/');
    switch (`${method} ${rest.join('/')}`) {
      case 'GET ':
        return this.exists ? json({}) : json({ code: 'not_found' }, 404);
      case 'PUT ':
        this.exists = true;
        return json({}, 201);
      case 'GET export': {
        const type = /^ws_type_s:"(.*)"$/.exec(
          url.searchParams.get('filter')!,
        )![1];
        const lines = [...this.docs.values()]
          .filter(d => d.ws_type_s === type)
          .map(d =>
            JSON.stringify({
              id: d.id,
              fields: { ws_hash_s: d.ws_hash_s },
            }),
          );
        return new Response(lines.join('\n'));
      }
      case 'POST documents':
        for (const doc of body.docs) {
          this.docs.set(doc.id, doc);
        }
        return json({ status: 'ok', indexed: body.docs.length, failed: 0 });
      case 'POST documents/_delete':
        for (const id of body.ids) {
          this.docs.delete(id);
        }
        return json({ status: 'ok' });
      case 'POST refresh':
        return json({});
      default:
        return json({ detail: `unexpected ${method} ${url.pathname}` }, 500);
    }
  };

  /** The documents sent in write requests since the last call. */
  takeWritten(): Array<Record<string, any>> {
    const written = this.requests
      .filter(r => r.path.endsWith('/documents'))
      .flatMap(r => r.body.docs);
    this.requests.length = 0;
    return written;
  }
}

function json(body: object, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
