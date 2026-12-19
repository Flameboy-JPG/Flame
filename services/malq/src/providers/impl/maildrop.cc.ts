import { fish } from '@/util/util';

import type { Mail, ProviderImpl } from '../Provider';

const GQL = 'https://api.maildrop.cc/graphql';
const HEADERS = { 'Content-Type': 'application/json' };

async function gql<T>(query: string): Promise<T> {
    const req = await fish(GQL, { method: 'POST', headers: HEADERS, body: JSON.stringify({ query }) });
    const res = await req.json() as { data: T };
    return res.data;
}

/**
 * maildrop.cc — no-auth GraphQL API. Any address on @maildrop.cc works
 * without registration; just query by mailbox name.
 */
export default class maildrop$cc implements ProviderImpl {
    async getDomains(): Promise<string[]> {
        return ['maildrop.cc'];
    }

    async createInbox(_address: string): Promise<void> {
        // no registration needed — any @maildrop.cc address is valid
    }

    async getMail(address: string): Promise<Mail[]> {
        const mailbox = address.split('@')[0];
        const list = await gql<{ inbox: Array<{ id: string; headerfrom: string; subject: string; date: string }> }>(
            `query { inbox(mailbox: ${JSON.stringify(mailbox)}) { id headerfrom subject date } }`,
        );

        return Promise.all((list.inbox ?? []).map(async (m) => {
            const full = await gql<{ message: { html?: string; data?: string } }>(
                `query { message(mailbox: ${JSON.stringify(mailbox)}, id: ${JSON.stringify(m.id)}) { html data } }`,
            );
            return {
                id: m.id,
                from: m.headerfrom,
                to: address,
                subject: m.subject,
                body: full.message?.html || full.message?.data || '',
                date: new Date(m.date).getTime(),
            };
        }));
    }
}
