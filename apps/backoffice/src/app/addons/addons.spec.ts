import { Addons } from './addons';
import { button, mount } from '../testing/harness';
import type { AddonList, AddonReview, AddonView } from '../api.service';

const manifest = (over = {}) => ({ id: 'acme.parcel', type: 'extension' as const, name: 'Acme Parcel', version: '1.0.0', developer: { name: 'Acme' }, openshop: '^0.2.0', ...over });
const addon = (over: Partial<AddonView> = {}): AddonView => ({
  id: 'acme.parcel', manifest: manifest(), status: 'on', edited: false, enabled: true, missing: [], hasSettings: true, failedEvents: 0, source: 'zip', fingerprint: 'f1', files: 3, bytes: 900,
  capabilities: [{ id: 'data:orders.read', label: 'Read orders', risk: 'x' }], acceptedRisks: [{ id: 'data:orders.read', label: 'Read orders', risk: 'x', version: '1.0.0', at: '2026-06-01T10:00:00Z' }],
  dependencies: [{ name: 'zod', version: '3.25.0' }], installedAt: '2026-06-01T10:00:00Z', updatedAt: '2026-06-01T10:00:00Z', ...over,
});
const list = (over: Partial<AddonList> = {}): AddonList => ({ items: [], folders: [], kept: [], apiVersion: '0.2.0', developerMode: false, maxZipMb: 20, folder: '/srv/addons', ...over });
const review = (over: Partial<AddonReview> = {}): AddonReview => ({
  manifest: manifest(), fingerprint: 'f1', files: 3, bytes: 900, action: 'install', installedVersion: null,
  capabilities: [{ id: 'network:api.acme.dev', label: 'Contact api.acme.dev', risk: null, isNew: false }], risks: [], dependencies: [], notes: [], ...over,
});
const zipFile = (name = 'acme.zip', size = 3) => new File([new Uint8Array(size)], name, { type: 'application/zip' });
async function setup(l = list()) {
  const m = await mount(Addons);
  await m.reply('GET', '/api/addons', l);
  /** Files are read in the background: waits until the review has been requested. */
  const reviewing = async () => {
    let seen = false;
    for (let i = 0; i < 200 && !seen; i++) { m.http.match((r) => { seen ||= r.url === '/api/addons/review'; return false; }); if (!seen) await new Promise((r) => setTimeout(r, 5)); }
    expect(seen).toBe(true);
    await m.settle();
  };
  const pick = async (file: File) => { m.cmp.choose({ target: { files: [file], value: '' } } as unknown as Event); await reviewing(); };
  return { ...m, pick, reviewing };
}

describe('Addons', () => {
  it('a zip is reviewed first; risks have to be accepted one by one; then exactly the reviewed package is installed', async () => {
    const m = await setup();
    expect(m.text()).toContain('No addons yet');
    await m.pick(zipFile());
    const risks = [{ id: 'network:*', label: 'Contact any server', risk: 'Can send data anywhere.' }, { id: 'data:orders.read', label: 'Read orders', risk: 'Sees names.' }];
    const req = await m.reply('POST', '/api/addons/review', review({ risks, notes: ['Not checked.'], dependencies: [{ name: 'zod', version: '3.25.0' }] }));
    expect(req.request.body).toEqual({ zip: 'AAAA' });
    expect(m.text()).toContain('Contact api.acme.dev');
    expect(m.text()).toContain('Sees names.');
    expect(m.text()).toContain('Not checked.');
    const install = () => button(m.el, 'Install') as HTMLButtonElement;
    expect(install().disabled).toBe(true);
    await m.check('input[name="network:*"]', true);
    expect(install().disabled).toBe(true);
    await m.check('input[name="data:orders.read"]', true);
    expect(install().disabled).toBe(false);
    await m.click(install());
    expect(m.text()).toContain('This can take a minute');
    const sent = await m.reply('POST', '/api/addons', addon());
    expect(sent.request.body).toEqual({ zip: 'AAAA', accept: ['network:*', 'data:orders.read'], fingerprint: 'f1' });
    await m.reply('GET', '/api/addons', list({ items: [addon()] }));
    expect(m.text()).toContain('Acme Parcel 1.0.0 is installed.');
    expect(m.el.querySelector('.review')).toBeNull();
  });

  it('dropping a file works like choosing it; other files and files that are too big never leave the browser', async () => {
    const m = await setup(list({ maxZipMb: 1 }));
    const drop = (file: File) => m.cmp.drop({ preventDefault() { /* */ }, dataTransfer: { files: [file] } } as unknown as DragEvent);
    drop(zipFile('addon.tar.gz')); await m.settle();
    expect(m.text('.alert')).toContain('zip files');
    drop(zipFile('big.zip', 1024 * 1024 + 1)); await m.settle();
    expect(m.text('.alert')).toContain('at most 1 MB');
    m.http.expectNone('/api/addons/review');
    drop(zipFile());
    await m.reviewing();
    await m.reply('POST', '/api/addons/review', review());
    expect(m.text('.review')).toContain('Acme Parcel');
  });

  it("shows the developer's mistakes with where they are", async () => {
    const m = await setup();
    await m.pick(zipFile());
    await m.reply('POST', '/api/addons/review', { error: 'This addon has mistakes.', code: 'invalid_manifest', issues: [{ path: 'main', message: 'is missing' }] }, 400);
    expect(m.text('.alert')).toContain('This addon has mistakes.');
    expect(m.text('.issues')).toContain('main is missing');
  });

  it('when there is something new to accept at installation, the review is shown again', async () => {
    const m = await setup(list({ folders: [{ folder: 'acme.parcel', name: 'Acme Parcel', version: '1.0.0', problem: null }, { folder: 'x', name: null, version: null, problem: 'No manifest here.' }] }));
    expect(m.text()).toContain('No manifest here.');
    await m.click(button(m.el, 'Review'));
    expect((await m.reply('POST', '/api/addons/review', review())).request.body).toEqual({ folder: 'acme.parcel' });
    await m.click(button(m.el, 'Install'));
    await m.reply('POST', '/api/addons', { error: 'Accept each of them.', code: 'risks_not_accepted', risks: [] }, 409);
    await m.reply('POST', '/api/addons/review', review({ risks: [{ id: 'dependencies:1', label: 'Use dependencies with 1 known security problem', risk: 'zod.' }] }));
    expect(m.text('.alert')).toContain('Accept each of them.');
    expect(m.text('.risks')).toContain('known security problem');
    expect((button(m.el, 'Install') as HTMLButtonElement).disabled).toBe(true);
  });

  it('says what an upgrade, going back, other files or the same package mean', async () => {
    const m = await setup();
    for (const [action, text, label] of [['upgrade', 'Upgrades version 0.9.0', 'Upgrade to 1.0.0'], ['downgrade', 'older than version 0.9.0', 'Go back to 1.0.0'], ['replace', 'with different files', 'Use these files'], ['unchanged', 'nothing to do', null]] as const) {
      m.cmp.review.set(review({ action, installedVersion: '0.9.0', capabilities: [{ id: 'a', label: 'A thing', risk: null, isNew: true }] }));
      await m.settle();
      expect(m.text('.what')).toContain(text);
      expect(m.text('.caps')).toContain('New in this version');
      if (label) expect(button(m.el, label)).toBeTruthy(); else expect([...m.el.querySelectorAll('.review .btn')].map((b) => b.textContent!.trim())).toEqual(['Close']);
    }
  });

  it('each addon says how it is doing and leads to its own page; edited files can be reviewed', async () => {
    const m = await setup(list({ developerMode: true, items: [
      addon(), addon({ id: 'a.changed', status: 'changed', edited: true }), addon({ id: 'a.missing', status: 'missing' }), addon({ id: 'a.old', status: 'incompatible' }), addon({ id: 'a.dev', edited: true }),
      addon({ id: 'a.wait', status: 'waiting', missing: ['apiKey'] }), addon({ id: 'a.halt', status: 'halted', halted: { at: '', reason: 'Error: boom' } }), addon({ id: 'a.fail', failedEvents: 2, hasSettings: false }),
    ] }));
    for (const t of ['files changed', 'files missing', 'needs addon API ^0.2.0', 'On, edited', 'Developer mode is on', 'Needs settings', 'kept crashing', 'Error: boom', '2 events could not be handled']) expect(m.text()).toContain(t);
    expect(m.all('table a.btn').map((b) => `${b.textContent!.trim()} ${b.getAttribute('href')}`).slice(0, 1)).toEqual(['Settings /addons/acme.parcel']);
    await m.click(button(m.el, 'Review changes'));
    expect((await m.reply('POST', '/api/addons/review', review({ action: 'replace', installedVersion: '1.0.0' }))).request.body).toEqual({ folder: 'a.changed' });
  });

  it('an addon that needs settings, or has something to say, opens its own page after installing', async () => {
    const m = await setup();
    const go = vi.spyOn(m.router, 'navigate').mockResolvedValue(true);
    await m.pick(zipFile());
    await m.reply('POST', '/api/addons/review', review());
    await m.click(button(m.el, 'Install'));
    await m.reply('POST', '/api/addons', { ...addon({ status: 'waiting', missing: ['apiKey'] }), notice: null });
    expect(go.mock.calls[0][0]).toEqual(['/addons', 'acme.parcel']);
    expect((go.mock.calls[0][1] as { state: { notice: string } }).state.notice).toContain('Fill in its settings');
  });

  it('data of removed addons can be erased, after a second click', async () => {
    const m = await setup(list({ kept: [{ id: 'acme.parcel', name: 'Acme Parcel', version: '1.0.0', removedAt: '2026-06-01T10:00:00Z' }] }));
    await m.click(button(m.el, 'Erase data'));
    m.http.expectNone('/api/addons/acme.parcel/data');
    await m.click(button(m.el, 'Click to erase for good'));
    await m.reply('DELETE', '/api/addons/acme.parcel/data', null);
    await m.reply('GET', '/api/addons', list());
    expect(m.text()).toContain('The data of Acme Parcel was erased.');
  });
});
