import { SiteStatusBar } from './site-status';
import { mount, button } from './testing/harness';
import type { SiteStatus } from './api.service';

const status = (over: Partial<SiteStatus> = {}): SiteStatus => ({ state: 'published', done: 12, total: 12, publishedAt: '2026-06-15T12:00:00Z', pages: 12, error: null, problems: [], ...over });

describe('Publishing status', () => {
  it('shows progress and looks again until everything is published', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const m = await mount(SiteStatusBar);
      await m.reply('GET', '/api/site', status({ state: 'publishing', done: 3 }));
      expect(m.text('[role=status]')).toContain('3 of 12 pages checked');
      vi.advanceTimersByTime(1000);
      await m.reply('GET', '/api/site', status());
      expect(m.text('[role=status]')).toContain('Up to date');
      expect(m.text('[role=status]')).toContain('12 pages');
      vi.advanceTimersByTime(5000);
      m.http.expectNone('/api/site');
    } finally { vi.useRealTimers(); }
  });
  it('says what is wrong and whose it is, and tries again', async () => {
    const m = await mount(SiteStatusBar);
    await m.reply('GET', '/api/site', status({ state: 'failed', error: { message: 'acme.parcel/shop/Map.svelte:1:30 Unexpected token', log: 'all of it', at: '' }, problems: [{ address: '/s/about', message: 'too much' }] }));
    expect(m.text()).toContain('Visitors still have the earlier pages');
    expect((m.el.querySelector('.alert a') as HTMLAnchorElement).textContent).toBe('Open acme.parcel');
    expect(m.text('pre')).toBe('all of it');
    expect(m.text()).toContain('1 page has a problem');
    await m.click(button(m.el, 'Publish again'));
    await m.reply('POST', '/api/site/publish', status());
    expect(m.el.querySelector('.alert')).toBeNull();
  });
});
