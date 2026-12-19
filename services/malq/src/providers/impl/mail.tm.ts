import { fish } from '@/util/util';

import type { Mail, ProviderImpl } from '../Provider';

type HydraMember<T> = { 'hydra:member': T[] };

async function mailApiFlow(base: string, address: string, password: string): Promise<string> {
    await fish(`${base}/accounts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address, password }),
    });
    const tokenReq = await fish(`${base}/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address, password }),
    });
    const tokenRes = await tokenReq.json() as { token?: string };
    if (!tokenRes.token) throw new Error(`${base}: no token returned`);
    return tokenRes.token;
}

/**
 * mail.tm — creates a throw-away account on the fly, exchanges credentials for
 * a short-lived JWT, then polls /messages with it.
 */
export default class mail$tm implements ProviderImpl {
    private readonly base = 'https://api.mail.tm';
    private token = '';
    private readonly password = Math.random().toString(36).slice(2, 18);
    private bodies: Record<string, string> = {};

    async getDomains(): Promise<string[]> {
        const req = await fish(`${this.base}/domains`);
        const res = await req.json() as HydraMember<{ domain: string }>;
        return (res['hydra:member'] ?? []).map((d) => d.domain);
    }

    async createInbox(address: string): Promise<void> {
        this.token = await mailApiFlow(this.base, address, this.password);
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
