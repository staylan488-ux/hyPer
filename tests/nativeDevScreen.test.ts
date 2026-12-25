// `curl localhost:8081/hyper/go?route=…` opens a screen in a running Debug app
// (native/scripts/dev-screen.cjs). Here the app is a plain HTTP client.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
const { createDevScreen } = createRequire(import.meta.url)('../native/scripts/dev-screen.cjs') as {
  createDevScreen: (options?: { holdMs?: number; goMs?: number }) => Middleware;
};

let server: Server;
let metro: string;
beforeEach(async () => {
  const devScreen = createDevScreen({ holdMs: 150, goMs: 400 });
  server = createServer((req, res) => devScreen(req, res, () => res.end('metro')));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  metro = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => {
  server.closeAllConnections();
  server.close();
});

type Reply = { id?: number; route?: string; device?: string; screen?: string; error?: string; screens?: string[] };
const ask = async (query: string): Promise<{ status: number } & Reply> => {
  const reply = await fetch(`${metro}/hyper/${query}`);
  return { status: reply.status, ...((await reply.json()) as Reply) };
};
const settle = () => new Promise((done) => setTimeout(done, 30));

describe('opening a screen from the command line', () => {
  it('hands the route to the app and answers only when the app says it is still', async () => {
    const asked = ask('next?device=Air');
    await settle();
    let answered = false;
    const went = ask('go?route=/train/history').then((reply) => ((answered = true), reply));
    const { id, route } = await asked;
    expect(route).toBe('/train/history');
    await settle();
    expect(answered).toBe(false);
    void ask(`next?device=Air&done=${id}&screen=/train/history`).catch(() => {});
    expect(await went).toMatchObject({ status: 200, device: 'Air', screen: '/train/history' });
  });

  it('waits for an app that is still launching, and needs no route', async () => {
    const went = ask('go');
    await settle();
    const { id, route } = await ask('next?device=Air');
    expect(route).toBeUndefined();
    void ask(`next?device=Air&done=${id}&screen=/today`).catch(() => {});
    expect(await went).toMatchObject({ status: 200, screen: '/today' });
  });

  it('sends the screen again to an app that was reloaded before it got there', async () => {
    const went = ask('go?route=/fuel');
    await settle();
    await ask('next?device=Air');
    const { id, route } = await ask('next?device=Air');
    expect(route).toBe('/fuel');
    void ask(`next?device=Air&done=${id}&screen=/fuel`).catch(() => {});
    expect((await went).status).toBe(200);
  });

  it('gives two requests one after the other, in order', async () => {
    const first = ask('go?route=/train');
    await settle();
    const second = ask('go?route=/fuel');
    await settle();
    const one = await ask('next?device=Air');
    expect(one.route).toBe('/train');
    const two = await ask(`next?device=Air&done=${one.id}&screen=/train`);
    expect(two.route).toBe('/fuel');
    void ask(`next?device=Air&done=${two.id}&screen=/fuel`).catch(() => {});
    expect((await first).screen).toBe('/train');
    expect((await second).screen).toBe('/fuel');
  });

  it('never guesses between two apps', async () => {
    void ask('next?device=Air').catch(() => {});
    const pro = ask('next?device=Pro');
    await settle();
    expect(await ask('go?route=/train')).toMatchObject({ status: 409, error: expect.stringContaining('Air, Pro') as string });
    void ask('go?route=/train&device=Pro').catch(() => {});
    expect((await pro).route).toBe('/train');
  });

  it('refuses a route the app has no screen for, and lists the real ones', async () => {
    const reply = await ask('go?route=/nope');
    expect(reply.status).toBe(404);
    expect(reply.screens).toEqual(expect.arrayContaining(['/today', '/train/history', '/log-food']));
    expect(reply.screens?.some((route) => /[(+]|_layout|index/.test(route))).toBe(false);
  });

  it('says so when no app is connected, or it never gets there', async () => {
    expect(await ask('go')).toMatchObject({ status: 504, error: expect.stringContaining('No Debug app') as string });
    void ask('next?device=Air').catch(() => {});
    await settle();
    expect(await ask('go?route=/train')).toMatchObject({ status: 504, error: expect.stringContaining('Air did not finish') as string });
  });

  it('lets an idle app ask again, and everything else through to Metro', async () => {
    const idle = await ask('next?device=Air');
    expect(idle).toEqual({ status: 200 });
    expect(await (await fetch(`${metro}/status`)).text()).toBe('metro');
  });
});
