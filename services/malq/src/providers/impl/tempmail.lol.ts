import { fish } from '@/util/util';

import type { Mail, ProviderImpl } from '../Provider';

/**
 * TempMail.lol — /generate/rush creates a random inbox and returns a token.
 * Uses generateInbox() because the service assigns its own address.
 */
export default class tempmail$lol implements ProviderImpl {
    private token = '';

    async getDomains(): Promise<string[]> {
        return [];
    }

    async createInbox(_address: string): Promise<void> {
        // no-op — generateInbox() is used instead
    }

    async generateInbox(): Promise<string> {
        const req = await fish('https://api.tempmail.lol/generate/rush');
        const res = await req.json() as { address: string; token: string };
        if (!res.address || !res.token) throw new Error('tempmail.lol: no address/token in response');
        this.token = res.token;
        return res.address;
    }

    async getMail(address: string): Promise<Mail[]> {
        const req = await fish(`https://api.tempmail.lol/auth/${encodeURIComponent(this.token)}`);
        const res = await req.json() as {
            email: Array<{
                subject: string;
                from: string;
                body?: string;
                html?: string;
                date?: string | number;
            }> | null;
        };

        return (res.email ?? []).map((m, i) => ({
            id: String(i),
            from: m.from,
            to: address,
            subject: m.subject,
            body: m.html || m.body || '',
            date: m.date ? new Date(m.date).getTime() : Date.now(),
        }));
    }
}
