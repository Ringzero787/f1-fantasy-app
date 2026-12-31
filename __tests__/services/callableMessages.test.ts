/**
 * F-218: what the real Firebase library makes of real answers, over HTTP. It adds the status to every
 * message, so a mocked error proves nothing about "is the function missing?" or what players read.
 */
import http from 'http';
import fs from 'fs';
import path from 'path';
import type { AddressInfo } from 'net';
import { deleteApp, initializeApp } from 'firebase/app';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { isMissingCallable, neverReached, withPlainErrors } from '../../src/utils/callableErrors';

const mockReal: { fns?: ReturnType<typeof getFunctions> } = {};
jest.mock('../../src/config/firebase', () => ({
  functions: {},
  httpsCallable: (_f: unknown, name: string) => withPlainErrors(httpsCallable(mockReal.fns!, name)),
}));
const answers: Record<string, [number, string, string]> = {
  locked: [400, 'application/json', JSON.stringify({ error: { status: 'FAILED_PRECONDITION', message: 'Team is locked', details: { reason: 'deadline' } } })],
  noTeam: [404, 'application/json', JSON.stringify({ error: { status: 'NOT_FOUND', message: 'Team not found' } })],
  notYours: [403, 'application/json', JSON.stringify({ error: { status: 'PERMISSION_DENIED', message: 'Not your team' } })],
  closed: [403, 'text/html', '<html><title>403 Forbidden</title></html>'],
  named: [200, 'application/json', JSON.stringify({ result: 'direct' })],
};
let shared: [number, string, string] = [404, 'text/html', '<html><title>404 Page not found</title></html>'];
const hits: string[] = [];
let server: http.Server; let app: ReturnType<typeof initializeApp>;
beforeAll(async () => {
  server = http.createServer((req, res) => {
    const name = req.url!.split('/').pop()!; hits.push(name);
    const [status, type, body] = name === 'playerCall' ? shared : answers[name] ?? [404, 'text/html', '<html></html>'];
    req.resume(); res.writeHead(status, { 'Content-Type': type }); res.end(body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  app = initializeApp({ projectId: 'demo-f218', apiKey: 'x', appId: 'x' }, 'f218');
  mockReal.fns = getFunctions(app, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
});
afterAll(async () => { await deleteApp(app); await new Promise((r) => server.close(r)); });
const fails = (name: string) => withPlainErrors(httpsCallable(mockReal.fns!, name))().then(() => { throw new Error('answered'); }, (e) => e);

it('the library does add the status, which is why it is taken off', async () => {
  await expect(httpsCallable(mockReal.fns!, 'locked')()).rejects.toThrow('Team is locked [400]');
});
it('a refusal reads as the server wrote it, with its code and details', async () => {
  expect(await fails('locked')).toMatchObject({ message: 'Team is locked', code: 'functions/failed-precondition', details: { reason: 'deadline' } });
});
it('tells a missing or closed function from a refusal', async () => {
  const seen = await Promise.all(['nowhere', 'closed', 'noTeam', 'notYours', 'locked'].map(fails));
  expect(seen.map(isMissingCallable)).toEqual([true, false, false, false, false]);
  expect(seen.map(neverReached)).toEqual([true, true, false, false, false]);
});
it.each([['missing', shared], ['closed to callers', answers.closed]])('a shared function that is %s: the named one answers', async (_w, answer) => {
  shared = answer as typeof shared; hits.length = 0;
  let m!: typeof import('../../src/services/playerCall'); jest.isolateModules(() => { m = require('../../src/services/playerCall'); });
  expect((await m.playerCallable('named')({ a: 1 })).data).toBe('direct');
  expect(hits).toEqual(['playerCall', 'named']);
});
it('no file calls the library directly', () => {
  const root = path.join(__dirname, '..', '..');
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(d, e.name)] : []));
  const users = [...walk(path.join(root, 'src')), ...walk(path.join(root, 'app'))].filter((f) => /import \{[^}]*httpsCallable[^}]*\} from 'firebase\/functions'/.test(fs.readFileSync(f, 'utf8')));
  expect(users.map((f) => path.relative(root, f))).toEqual(['src/config/firebase.ts']);
});
