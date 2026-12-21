import { TestBed } from '@angular/core/testing';
import { DatabasePage } from './database';
import { button, mount } from './testing/harness';
import type { DatabaseMove, DatabaseState } from './api.service';

const field = (key: string, type: 'text' | 'secret', over: object = {}) => ({ key, title: key, help: null, required: true, type, ...over });
const move = (over: Partial<DatabaseMove> = {}): DatabaseMove => ({ state: 'copying', from: { name: 'SQLite', about: 'the file shop.db' }, to: { driver: 'openshop.postgres', name: 'PostgreSQL', about: 'PostgreSQL 16 at db' }, progress: { pass: 1, collection: 'orders', documents: 500, total: 1000, different: null }, startedAt: '2026-06-01T10:00:00Z', endedAt: null, error: null, ...over });
const state = (over: Partial<DatabaseState> = {}): DatabaseState => ({
  current: { driver: 'openshop.sqlite', name: 'SQLite', about: 'the file shop.db', since: null, fromEnvironment: true }, move: null, servers: 1,
  drivers: [{ id: 'openshop.sqlite', name: 'SQLite', description: 'One file', version: '1.0.0', developer: 'OpenShop', included: true, fields: [field('file', 'text', { default: 'openshop.db' })], values: {} },
    { id: 'openshop.postgres', name: 'PostgreSQL', description: 'A server', version: '1.0.0', developer: 'OpenShop', included: true, fields: [field('url', 'secret'), field('schema', 'text', { default: 'openshop' })], values: {} }], ...over,
});
const setup = async (s = state()) => { const m = await mount(DatabasePage); await m.reply('GET', '/api/database', s); return { ...m, pg: () => m.el.querySelector<HTMLElement>('[aria-label="PostgreSQL"]')! }; };

describe('Database', () => {
  afterEach(() => vi.useRealTimers());
  it('tries a database out before the shop can move to it; what is changed afterwards has to be tried again', async () => {
    const m = await setup();
    expect(m.text('.in-use')).toContain('SQLiteIn usethe file shop.db Chosen by whoever started this server.');
    await m.click(button(m.pg(), 'Use this…'));
    expect(m.text('form')).not.toContain('Move my shop');
    await m.click(button(m.pg(), 'Try it out'));
    await m.reply('POST', '/api/database/check', { error: 'Please fix the highlighted fields.', fields: [{ field: 'url', message: 'is required' }] }, 400);
    expect(m.text('.ferr')).toBe('is required');
    await m.type('input[name="url"]', 'postgres://x');
    await m.click(button(m.pg(), 'Try it out'));
    expect((await m.reply('POST', '/api/database/check', { name: 'PostgreSQL', about: 'PostgreSQL 16 at db', found: { kind: 'empty' } })).request.body).toEqual({ driver: 'openshop.postgres', values: { schema: 'openshop' }, secrets: { url: 'postgres://x' } });
    expect(m.text('.found')).toContain('It works: PostgreSQL 16 at db. It is empty');
    await m.type('input[name="schema"]', 'other');
    expect(m.el.querySelector('.found')).toBeNull();
    await m.click(button(m.pg(), 'Try it out'));
    await m.reply('POST', '/api/database/check', { name: 'PostgreSQL', about: 'x', found: { kind: 'empty' } });
    await m.click(button(m.pg(), 'Move my shop to it'));
    expect((await m.reply('POST', '/api/database/move', state({ move: move() }), 202)).request.body).toEqual({ driver: 'openshop.postgres', values: { schema: 'other' }, secrets: { url: 'postgres://x' } });
    expect(m.text('[aria-label="Move"]')).toContain('Moving from SQLite to PostgreSQL');
    expect(m.all('form').length).toBe(0);
  });
  it('a shop that is in it already is only replaced when the owner says so', async () => {
    const m = await setup();
    await m.click(button(m.pg(), 'Use this…'));
    await m.type('input[name="url"]', 'postgres://x');
    await m.click(button(m.pg(), 'Try it out'));
    await m.reply('POST', '/api/database/check', { name: 'PostgreSQL', about: 'x', found: { kind: 'shop', name: 'Maison Dune', products: 25, orders: 13, customers: 8, movedAt: '2026-06-01T10:00:00Z' } });
    expect(m.text('.found')).toContain('Maison Dune, with 25 products, 13 orders and 8 customers. Your shop left it on 1 Jun 2026');
    const go = () => button(m.pg(), 'Move my shop to it') as HTMLButtonElement;
    expect(go().disabled).toBe(true);
    await m.check('input[name="replace"]', true);
    await m.click(go());
    expect((await m.reply('POST', '/api/database/move', { error: 'The shop is being moved to another database already.', code: 'busy' }, 409)).request.body.replace).toBe(true);
    expect(m.text('.alert')).toContain('already');
    expect(button(m.pg(), 'Try it out')).toBeTruthy();
  });
  it('shows how far the move is, can stop it until the last part, and says how it ended', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const m = await setup(state({ move: move() })), bar = () => m.el.querySelector('.progress')!.getAttribute('aria-valuenow');
    expect([bar(), m.text('.steps .on')]).toEqual(['50', 'Copy everything']);
    await m.click(button(m.el, 'Stop the move'));
    await m.reply('POST', '/api/database/cancel', { error: "It is in its last part, which can't be stopped any more." }, 409);
    expect(m.text('.alert')).toContain('last part');
    const next = async (x: DatabaseMove, over: Partial<DatabaseState> = {}) => { vi.advanceTimersByTime(1000); await m.reply('GET', '/api/database', state({ move: x, ...over })); };
    await next(move({ progress: { pass: 2, collection: null, documents: 1200, total: 1000, different: 3 } }));
    expect([bar(), m.text('.steps .on')]).toEqual(['100', 'Copy what has changed since']);
    await next(move({ state: 'closing' }));
    expect(m.text('.steps .on')).toBe('Switch over');
    expect(m.text('[aria-label="Move"]')).toContain('orders and changes wait');
    expect(m.all('[aria-label="Move"] button').length).toBe(0);
    await next(move({ state: 'done', endedAt: '2026-06-01T10:05:00Z' }), { current: { driver: 'openshop.postgres', name: 'PostgreSQL', about: 'PostgreSQL 16 at db', since: '2026-06-01T10:05:00Z', fromEnvironment: false }, servers: 2 });
    expect(m.text('.ok-msg')).toContain('Your shop moved from SQLite to PostgreSQL');
    expect(m.text('.in-use')).toContain('PostgreSQLIn usePostgreSQL 16 at db Since 1 Jun 2026');
    expect(m.text('.in-use')).toContain('2 servers use it.');
    vi.advanceTimersByTime(5000);
    expect(await m.replyAll('GET', '/api/database', state())).toBe(0);
  });
  it('after a move that failed or was stopped, the shop is where it was', async () => {
    expect((await setup(state({ move: move({ state: 'failed', endedAt: 'x', error: 'the disk is full' }) }))).text('.alert')).toContain('failed: the disk is full Your shop is still on SQLite');
    TestBed.resetTestingModule();
    expect((await setup(state({ move: move({ state: 'cancelled', endedAt: 'x' }) }))).text('.note-box')).toContain('was stopped. Your shop is still on SQLite');
  });
});
