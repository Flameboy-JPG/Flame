import { fish } from '@/util/util';

import type { Mail, ProviderImpl } from '../Provider';

type HydraMember<T> = { 'hydra:member': T[] };

/**
 * mail.gw — sister service to mail.tm, identical API surface, different domains.
 * Having both increases domain diversity since they don't share the same blocked-list.
 */
export default class mail$gw implements ProviderImpl {
    private readonly base = 'https://api.mail.gw';
    private token = '';
    private readonly password = Math.random().toString(36).slice(2, 18);
    private bodies: Record<string, string> = {};

    async getDomains(): Promise<string[]> {
        const req = await fish(`${this.base}/domains`);
        const res = await req.json() as HydraMember<{ domain: string }>;
        return (res['hydra:member'] ?? []).map((d) => d.domain);
    }

    async createInbox(address: string): Promise<void> {
        await fish(`${this.base}/accounts`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ address, password: this.password }),
        });
        const tokenReq = await fish(`${this.base}/token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ address, password: this.password }),
        });
        const tokenRes = await tokenReq.json() as { token?: string };
        if (!tokenRes.token) throw new Error('mail.gw: no token returned');
        this.token = tokenRes.token;
    }

    async getMail(address: string): Promise<Mail[]> {
        const req = await fish(`${this.base}/messages`, {
            headers: { Authorization: `Bearer ${this.token}` },
        });
        const res = await req.json() as HydraMember<{
            id: string; subject: string; from: { address: string }; createdAt: string;
        }>;

        return Promise.all((res['hydra:member'] ?? []).map(async (m) => {
            let body = this.bodies[m.id] ?? '';
            if (!body) {
                const bodyReq = await fish(`${this.base}/messages/${m.id}`, {
                    headers: { Authorization: `Bearer ${this.token}` },
                });
                const bodyRes = await bodyReq.json() as { html?: string[]; text?: string };
                body = (bodyRes.html ?? []).join('') || bodyRes.text || '';
                this.bodies[m.id] = body;
            }
            return {
                id: m.id,
                from: m.from.address,
                to: address,
                subject: m.subject,
                body,
                date: new Date(m.createdAt).getTime(),
            };
        }));
    }
}
