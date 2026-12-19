import { fish } from '@/util/util';

import type { Mail, ProviderImpl } from '../Provider';

const BASE = 'https://www.1secmail.com/api/v1/';

export default class _1secmail$com implements ProviderImpl {
    async getDomains(): Promise<string[]> {
        const req = await fish(`${BASE}?action=getDomainList`);
        return req.json() as Promise<string[]>;
    }

    async createInbox(_address: string): Promise<void> {
        // any address is valid on 1secmail — no registration needed
    }

    async getMail(address: string): Promise<Mail[]> {
        const [login, domain] = address.split('@');
        const req = await fish(`${BASE}?action=getMessages&login=${encodeURIComponent(login)}&domain=${encodeURIComponent(domain)}`);
        const list = await req.json() as Array<{ id: number; from: string; subject: string; date: string }>;

        return Promise.all(list.map(async (m) => {
            const bodyReq = await fish(`${BASE}?action=readMessage&login=${encodeURIComponent(login)}&domain=${encodeURIComponent(domain)}&id=${m.id}`);
            const body = await bodyReq.json() as { htmlBody?: string; textBody?: string };
            return {
                id: String(m.id),
                from: m.from,
                to: address,
                subject: m.subject,
                body: body.htmlBody || body.textBody || '',
                date: new Date(m.date).getTime(),
            };
        }));
    }
}
