import { fish } from '@/util/util';

import type { Mail, ProviderImpl } from '../Provider';

const BASE = 'https://api.guerrillamail.com/ajax.php';
const HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
    'Referer': 'https://guerrillamail.com/',
    'Accept': 'application/json',
};

/**
 * Guerrilla Mail — session-based temp mail via ajax.php.
 * Uses generateInbox() because Guerrilla assigns its own random address.
 */
export default class guerrillamail$com implements ProviderImpl {
    private sidToken = '';
    private bodies: Record<string, string> = {};

    async getDomains(): Promise<string[]> {
        return [];
    }

    async createInbox(_address: string): Promise<void> {
        // no-op — generateInbox() is used instead
    }

    async generateInbox(): Promise<string> {
        const req = await fish(`${BASE}?f=get_email_address&t=${Date.now()}`, { headers: HEADERS });
        const res = await req.json() as { email_addr: string; sid_token: string };
        if (!res.email_addr || !res.sid_token) throw new Error('guerrillamail: no address in response');
        this.sidToken = res.sid_token;
        return res.email_addr;
    }

    async getMail(address: string): Promise<Mail[]> {
        const req = await fish(
            `${BASE}?f=get_email_list&sid_token=${encodeURIComponent(this.sidToken)}&offset=0`,
            { headers: HEADERS },
        );
        const res = await req.json() as {
            list?: Array<{ mail_id: string; mail_from: string; mail_subject: string; mail_timestamp: string }>;
        };

        return Promise.all((res.list ?? []).map(async (m) => {
            let body = this.bodies[m.mail_id] ?? '';
            if (!body) {
                const bodyReq = await fish(
                    `${BASE}?f=fetch_email&sid_token=${encodeURIComponent(this.sidToken)}&email_id=${m.mail_id}`,
                    { headers: HEADERS },
                );
                const bodyRes = await bodyReq.json() as { mail_body?: string };
                body = bodyRes.mail_body ?? '';
                this.bodies[m.mail_id] = body;
            }
            return {
                id: m.mail_id,
                from: m.mail_from,
                to: address,
                subject: m.mail_subject,
                body,
                date: Number(m.mail_timestamp) * 1000,
            };
        }));
    }
}
