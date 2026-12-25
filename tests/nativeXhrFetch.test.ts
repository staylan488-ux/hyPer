import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { xhrFetch } from '../native/src/platform/xhrFetch';

/** React Native's XMLHttpRequest, as far as xhrFetch uses it. */
class FakeXhr {
  static last: FakeXhr;
  onload = () => {};
  onerror = () => {};
  ontimeout = () => {};
  withCredentials = true;
  status = 0;
  statusText = '';
  responseText = '';
  responseHeaders = '';
  opened: string[] = [];
  sent: Record<string, string> = {};
  body: unknown;
  abort = vi.fn();
  constructor() { FakeXhr.last = this; }
  open(method: string, url: string) { this.opened = [method, url]; }
  setRequestHeader(name: string, value: string) { this.sent[name] = value; }
  getAllResponseHeaders() { return this.responseHeaders; }
  send(body: unknown) { this.body = body; }
  answer(status: number, responseText = '', responseHeaders = '') {
    Object.assign(this, { status, responseText, responseHeaders });
    this.onload();
  }
}

const URL_ = 'https://xhr.test/rest/v1/sets?select=id';

beforeEach(() => { vi.stubGlobal('XMLHttpRequest', FakeXhr); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('xhrFetch', () => {
  it('sends the method, headers and body as given, without cookies', async () => {
    const answer = xhrFetch(URL_, { method: 'PATCH', headers: new Headers({ apikey: 'key', Prefer: 'return=representation' }), body: '{"reps":8}' });
    expect(FakeXhr.last.opened).toEqual(['PATCH', URL_]);
    expect(FakeXhr.last.sent).toEqual({ apikey: 'key', prefer: 'return=representation' });
    expect(FakeXhr.last.body).toBe('{"reps":8}');
    expect(FakeXhr.last.withCredentials).toBe(false);
    FakeXhr.last.answer(200, '{"id":"set"}', 'content-type: application/json; charset=utf-8\r\ncontent-range: 0-0/1\r\n');
    const response = await answer;
    expect([response.status, response.ok, response.headers.get('content-range')]).toEqual([200, true, '0-0/1']);
    expect(await response.json()).toEqual({ id: 'set' });
  });

  it('gives back refusals and empty answers as fetch does', async () => {
    const refused = xhrFetch(new URL(URL_));
    expect(FakeXhr.last.opened).toEqual(['GET', URL_]);
    FakeXhr.last.answer(409, '{"code":"23505"}');
    expect([(await refused).ok, await (await refused).json()]).toEqual([false, { code: '23505' }]);

    const empty = xhrFetch(URL_, { method: 'PATCH' });
    FakeXhr.last.answer(204);
    const response = await empty;
    expect([response.status, await response.text(), response.headers.get('content-type')]).toEqual([204, '', null]);
  });

  it('fails like fetch with no signal', async () => {
    const answer = xhrFetch(URL_);
    FakeXhr.last.onerror();
    await expect(answer).rejects.toBeInstanceOf(TypeError);
  });

  it('stops when told to, and is not started when already stopped', async () => {
    const controller = new AbortController();
    const answer = xhrFetch(URL_, { signal: controller.signal });
    const { last } = FakeXhr;
    controller.abort();
    await expect(answer).rejects.toMatchObject({ name: 'AbortError' });
    expect(last.abort).toHaveBeenCalledTimes(1);
    await expect(xhrFetch(URL_, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(FakeXhr.last).toBe(last);
  });
});
