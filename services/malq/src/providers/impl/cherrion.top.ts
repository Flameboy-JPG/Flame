import type { Mail, ProviderImpl } from '../Provider';
import { getMails } from '../../inbox-store';

/**
 * Custom provider for @cherrion.top.
 *
 * Emails arrive via Cloudflare Email Routing → Email Worker → main Fastify
 * server → /api/v1/inbound (localhost) → inbox-store. This provider just
 * exposes the already-stored messages; createInbox() is a no-op because the
 * catch-all rule on cherrion.top accepts every address without setup.
 */
export default class cherrion$top implements ProviderImpl {
    async getDomains(): Promise<string[]> {
        return ['cherrion.top'];
    }

    async createInbox(_address: string): Promise<void> {
        // no-op: Cloudflare catch-all accepts any @cherrion.top address
    }

    async getMail(address: string): Promise<Mail[]> {
        return getMails(address).map(m => ({
            from: m.from,
            to: m.to,
            subject: m.subject,
            body: m.body,
            date: m.date,
        }));
    }
}
