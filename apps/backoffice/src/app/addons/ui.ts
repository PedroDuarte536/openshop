import { AddonView } from '../api.service';

/** What an addon's status means, and what to do about it. The same words in the list and on its page. */
export function statusOf(a: AddonView, apiVersion?: string): { label: string; cls: string; help: string } {
  if (a.edited && a.status === 'on') return { label: 'On, edited', cls: 'info', help: '' };
  switch (a.status) {
    case 'on': return { label: a.manifest.type === 'extension' ? 'On' : 'In use', cls: 'ok', help: a.failedEvents ? `${a.failedEvents} ${a.failedEvents === 1 ? 'event' : 'events'} could not be handled.` : '' };
    case 'off': return { label: 'Off', cls: '', help: a.manifest.events?.length ? "While it is off it isn't told about orders and other changes, and it won't hear about them later." : '' };
    case 'waiting': return { label: 'Needs settings', cls: 'warn', help: 'It starts when its settings are complete.' };
    case 'halted': return { label: 'Stopped: kept crashing', cls: 'bad', help: a.halted?.reason ?? '' };
    case 'changed': return { label: 'Stopped: files changed', cls: 'bad', help: 'Someone edited its files on the server. Review them to use it again.' };
    case 'missing': return { label: 'Stopped: files missing', cls: 'bad', help: 'Install it again, or remove it.' };
    case 'incompatible': return { label: 'Stopped: not compatible', cls: 'warn', help: `It needs addon API ${a.manifest.openshop}${apiVersion ? `; this shop has ${apiVersion}` : ''}. Look for a newer version.` };
    case 'installed': return { label: 'Installed', cls: 'info', help: 'Not in use.' };
  }
}
