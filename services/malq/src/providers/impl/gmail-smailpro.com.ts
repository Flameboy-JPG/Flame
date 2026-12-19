import { fish } from '@/util/util';

import type { Mail, ProviderImpl } from '../Provider';

/**
 * smailpro.com — generates @gmail.com and @outlook.com addresses via api.sonjj.com.
 *
 * RaccoonGame never blocks Gmail/Outlook domains, making this provider
 * valuable as a fallback when tempmailhub.org is unreachable.
 *
 * The original implementation (moved to removed/) was broken: createInbox()
 * generated a Gmail address but discarded it with `void 0`, so getMail() was
 * called with the wrong address. Using generateInbox() fixes this — malq
 * stores the returned address and passes it back to getMail().
 */
export default class gmail_smailpro$com implements ProviderImpl {
    private bodies: Record<string, string> = {};

    async getDomains(): Promise<string[]> {
        return [];
    }

    async createInbox(_address: string): Promise<void> {
        // no-op — generateInbox() is used instead
    }

    private async getPayload(url: string, params: [string, string][] = []): Promise<string> {
        const qs = params.map(([a, b]) => `&${a}=${encodeURIComponent(b)}`).join('');
        const req = await fish('https://smailpro.com/app/payload?url=' + encodeURIComponent(url) + qs);
        return (await req.text()).trim();
    }

    async generateInbox(): Promise<string> {
        const payload = await this.getPayload('https://api.sonjj.com/v1/temp_email/create');
        const req = await fish('https://api.sonjj.com/v1/temp_email/create?payload=' + payload);
        const res = await req.json() as { email: string };
        if (!res.email) throw new Error('smailpro: no email in create response');
        return res.email;
    }

    async getMail(address: string): Promise<Mail[]> {
        const payload = await this.getPayload('https://api.sonjj.com/v1/temp_email/inbox', [['email', address]]);
        const req = await fish('https://api.sonjj.com/v1/temp_email/inbox?payload=' + payload);
        const res = await req.json() as {
            messages: Array<{
                mid: string;
                textTo: string;
                textFrom: string;
                textSubject: string;
                textDate: string;
            }>;
        };

        const list: Mail[] = res.messages.map((m) => ({
            id: m.mid,
            from: m.textFrom,
            to: m.textTo,
            subject: m.textSubject,
            body: this.bodies[m.mid] || '',
            date: new Date(m.textDate).getTime(),
        }));

        return Promise.all(list.map(async (e) => {
            if (!e.body && e.id) {
                const p = await this.getPayload('https://api.sonjj.com/v1/temp_email/message', [['email', address], ['mid', e.id]]);
                const bodyReq = await fish('https://api.sonjj.com/v1/temp_email/message?payload=' + p);
                const bodyRes = await bodyReq.json() as { body: string };
                e.body = bodyRes.body ?? '';
                this.bodies[e.id] = e.body;
            }
            return e;
        }));
    }
}
