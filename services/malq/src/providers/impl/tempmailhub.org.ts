import { fish } from '@/util/util';
import type { Mail, ProviderImpl } from '../Provider';

const BASE = 'https://api.tempmailhub.org';

/**
 * tempmailhub.org — generates API-controlled Gmail accounts.
 *
 * The service owns real Gmail mailboxes and exposes them via an unauthenticated
 * REST API. Addresses look like ordinary @gmail.com addresses so RaccoonGame
 * (and other sites that block known disposable domains) accepts them.
 *
 * Flow: generateInbox() → POST /emails → { email, email_id }
 *       getMail(address) → POST /emails/messages?email_id=N
 */
export default class tempmailhub$org implements ProviderImpl {
    // address → { emailId, createdAt } — one entry per session instance
    private sessions = new Map<string, { emailId: number; createdAt: number }>();

    async getDomains(): Promise<string[]> {
        return ['gmail.com'];
    }

    async createInbox(_address: string): Promise<void> {
        // no-op — generateInbox() is used instead
    }

    async generateInbox(): Promise<string> {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 8_000);
        let res: Response;
        try {
            res = await fish(`${BASE}/emails`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ctrl.signal });
        } finally {
            clearTimeout(t);
        }
        if (!res.ok) throw new Error(`tempmailhub POST /emails → HTTP ${res.status}`);
        const data = await res.json() as { email: string; email_id: number };
        if (!data.email || !data.email_id) throw new Error('tempmailhub: unexpected response shape');
        // Store createdAt so getMail can discard old messages from a shared inbox.
        // tempmailhub reuses a small pool of Gmail accounts, so an inbox may
        // already contain unrelated mail from prior sessions.
        this.sessions.set(data.email, { emailId: data.email_id, createdAt: Date.now() });
        return data.email;
    }

    async getMail(address: string): Promise<Mail[]> {
        const session = this.sessions.get(address);
        if (!session) throw new Error(`tempmailhub: no session for ${address}`);
        const { emailId, createdAt } = session;
        const res = await fish(`${BASE}/emails/messages?email_id=${emailId}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
        });
        if (!res.ok) throw new Error(`tempmailhub POST /emails/messages → HTTP ${res.status}`);
        const data = await res.json() as {
            emails: Array<{
                id: string;
                subject: string;
                senderName: string;
                senderEmail: string;
                date: string;
                body: string;
            }>;
        };
        return (data.emails ?? [])
            .map(m => ({
                id: m.id,
                from: m.senderEmail,
                to: address,
                subject: m.subject ?? '',
                body: m.body ?? '',
                date: m.date ? new Date(m.date).getTime() : Date.now(),
            }))
            // Only return messages that arrived after this session was created.
            // The inbox pool is small and shared, so older messages from prior
            // sessions would otherwise produce false-positive verification codes.
            .filter(m => m.date >= createdAt - 5_000); // 5 s slack for clock skew
    }
}
