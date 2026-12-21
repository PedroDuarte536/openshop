import { ThemesPage } from './themes';
import { button, mount } from './testing/harness';
import { DEFAULT_THEME } from '@openshop/renderer';
import { drawnByTheme, type ThemeInfo, type Themes } from './api.service';

const nord = (over: Partial<ThemeInfo> = {}): ThemeInfo => ({ id: 'acme.nord', name: 'Nord', description: 'Calm', version: '1.0.0', developer: 'Acme', inUse: false, look: { ...DEFAULT_THEME, primary: '#0a7a5c' }, draws: { layout: true, pages: ['product'] }, blocks: ['Quote'], hasSettings: true, ...over });
const themes = (over: Partial<Themes> = {}): Themes => ({ current: null, items: [nord()], before: null, look: DEFAULT_THEME, ...over });

describe('Themes', () => {
  async function setup(t = themes()) { const m = await mount(ThemesPage); await m.reply('GET', '/api/themes', t); await m.replyAll('GET', '/api/site', { state: 'published', done: 0, total: 0, publishedAt: null, pages: 1, error: null, problems: [] }); return m; }
  it('says what each draws, and uses one with or without its colours', async () => {
    const m = await setup();
    expect(m.text('[data-theme="none"]')).toContain('In use');
    expect(m.text('[data-theme="acme.nord"]')).toContain('Draws: what is around every page, product page. Brings blocks for your pages: Quote.');
    await m.click(button(m.el.querySelector('[data-theme="acme.nord"]')!, 'Use it'));
    expect((await m.reply('PUT', '/api/themes/current', themes({ current: 'acme.nord', items: [nord({ inUse: true })], before: { id: null, name: null, at: '2026-06-01T10:00:00Z' } }))).request.body).toEqual({ id: 'acme.nord', look: true });
    expect(m.text('.ok-msg')).toBe('Your shop uses Nord now.');
    expect(m.text('.back')).toContain("OpenShop's own look");
    await m.click(button(m.el, 'Go back to it'));
    expect((await m.reply('PUT', '/api/themes/current', themes())).request.body).toEqual({ back: true });
    await m.check('[data-theme="acme.nord"] input', false);
    await m.click(button(m.el.querySelector('[data-theme="acme.nord"]')!, 'Use it'));
    const bad = await m.reply('PUT', '/api/themes/current', { error: "The shop's pages can't be made with Nord. Nothing was changed.", issues: [{ path: 'Nord', message: 'Layout.astro:2 Unexpected token' }] }, 422);
    expect(bad.request.body).toEqual({ id: 'acme.nord', look: false });
    expect(m.text('.alert')).toContain('Nothing was changed.');
    expect(m.text('.alert .mt')).toBe('Layout.astro:2 Unexpected token');
  });
  it('opens a preview in a new tab, and says where it is when the browser blocks it', async () => {
    const m = await setup(), tab = { location: { href: '' }, close: vi.fn() }, open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    await m.click(button(m.el, 'Look at it'));
    expect((await m.reply('POST', '/api/themes/preview', { path: '/shop-preview/x', url: 'https://shop.test/shop-preview/x' })).request.body).toEqual({ id: 'acme.nord', look: true });
    expect(tab.location.href).toBe('https://shop.test/shop-preview/x');
    open.mockReturnValue(null);
    await m.click(button(m.el, 'Look at it'));
    await m.reply('POST', '/api/themes/preview', { path: '/shop-preview/x', url: null });
    expect(m.text('.ok-msg')).toContain('blocked the new tab. Open /shop-preview/x');
  });
  it('knows which designs a theme draws itself', () => {
    const t = themes({ items: [nord({ inUse: true })] });
    expect([drawnByTheme(t, 'product'), drawnByTheme(t, 'header'), drawnByTheme(t, 'category'), drawnByTheme(t, null), drawnByTheme(themes(), 'product'), drawnByTheme(null, 'product')]).toEqual(['Nord', 'Nord', null, null, null, null]);
  });
});
