// fetch over React Native's own networking. Expo's global fetch and this one
// run on separate iOS URL sessions, so they never share a connection: when one
// has gone dead, the other still gets through (src/lib/twoLanes). Text bodies
// only, which is all the database and the edge functions use.
export const xhrFetch: typeof fetch = (input, init) => new Promise<Response>((resolve, reject) => {
  const signal = init?.signal;
  // React Native's AbortSignal may carry no reason.
  const aborted = () => reject(signal?.reason ?? new DOMException('Request aborted', 'AbortError'));
  if (signal?.aborted) {
    aborted();
    return;
  }
  const xhr = new XMLHttpRequest();
  const abort = () => {
    aborted();
    xhr.abort();
  };
  const done = () => signal?.removeEventListener('abort', abort);

  xhr.onload = () => {
    done();
    const headers = new Headers();
    for (const line of xhr.getAllResponseHeaders().trim().split(/[\r\n]+/)) {
      const colon = line.indexOf(':');
      if (colon > 0) headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
    }
    // A 204 may not carry even an empty body.
    resolve(new Response(xhr.responseText || null, { status: xhr.status, statusText: xhr.statusText, headers }));
  };
  xhr.onerror = () => {
    done();
    reject(new TypeError('Network request failed'));
  };
  xhr.ontimeout = xhr.onerror;
  signal?.addEventListener('abort', abort);

  xhr.open(init?.method ?? 'GET', input instanceof URL ? input.href : typeof input === 'string' ? input : input.url);
  xhr.withCredentials = false;
  new Headers(init?.headers).forEach((value, name) => xhr.setRequestHeader(name, value));
  xhr.send((init?.body as string | null | undefined) ?? null);
});
