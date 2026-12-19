console.log('[malq] init');

import fs from 'node:fs';
import path from 'node:path';

import Elysia from 'elysia';

import Domains from './util/Domains';

import { demoApp, demoTokens } from './demo.ts';
import { storeMail } from './inbox-store';
import { WORKING_PROVIDERS } from './working-providers';

import type { ProviderImpl } from './providers/Provider';

const providerDir = path.join(import.meta.dirname, 'providers', 'impl');
const configuredOnlyProvider = Bun.env.MALQ_ONLY_PROVIDER;
let providerFiles = fs.readdirSync(providerDir).filter((file) => file.endsWith('.ts') || file.endsWith('.js'));
const providerSubdirs = fs.readdirSync(providerDir).filter((file) => fs.statSync(path.join(providerDir, file)).isDirectory());

for (const subdir of providerSubdirs) {
    const subdirPath = path.join(providerDir, subdir);
    const subdirFiles = fs.readdirSync(subdirPath).filter((file) => file.endsWith('.ts') || file.endsWith('.js'));
    for (const file of subdirFiles) providerFiles.push(path.join(subdir, file));
}

// A pinned provider is an operational isolation boundary, not only a choice
// made when creating a session. Do not import or initialize dozens of remote
// providers when production exclusively uses the local cherrion.top relay;
// one slow getDomains() call would otherwise prevent port 4400 from opening.
if (configuredOnlyProvider) {
    providerFiles = providerFiles.filter((file) => file.replace(/\.(ts|js)$/, '') === configuredOnlyProvider);
    if (providerFiles.length === 0)
        throw new Error(`MALQ_ONLY_PROVIDER "${configuredOnlyProvider}" does not match an installed provider`);
}

const providers: Map<string, { new(): ProviderImpl }> = new Map();

for (const providerFile of providerFiles) {
    if (providerFile.includes('_')) continue;

    const providerPath = path.join(providerDir, providerFile);
    const providerModule = await import(providerPath);
    providers.set(providerFile.replace('.ts', ''), providerModule.default);
}

// Drop providers that failed the last providerCheck run.
// Re-run `bun tests/providerCheck.ts --write` to refresh this list.
for (const key of Array.from(providers.keys())) {
    if (!WORKING_PROVIDERS.includes(key)) {
        providers.delete(key);
    }
}

console.log(`[malq] identified ${providers.size} providers (${WORKING_PROVIDERS.length} in allowlist)`);

let checkedProviders: string[] = [];
let progressInterval = setInterval(() => {
    console.log([
        '[malq] fetching domains...',
        `(${checkedProviders.length}/${providers.size})`,
        ((providers.size - checkedProviders.length) <= 3) && `- pend. ${providers.keys().filter(e => !checkedProviders.includes(e)).toArray().join(', ')}`
    ].filter(e => e).join(' '));
}, 1067);

await Promise.all(Array.from(providers).map(async ([name, Provider]) => {
    try {
        const p = new Provider();
        const d = await p.getDomains();
        Domains.set(p.constructor.name, d);
    } catch (e) {
        console.error(`[malq] domain fetching for "${name}" encountered an error`, e);
        console.error(`[malq] the provider will not be used this launch`);
        providers.delete(name);
    } finally {
        checkedProviders.push(name);
    }
}));

clearInterval(progressInterval);

// Startup must not depend on GitHub being reachable. A compact local list is
// plenty: the random suffix supplies uniqueness and the address only needs to
// look ordinary enough for registration.
const firstNameList = ['alex', 'ben', 'caleb', 'daniel', 'eli', 'felix', 'james', 'leo', 'mason', 'noah'];
const lastNameList = ['adams', 'baker', 'carter', 'diaz', 'evans', 'foster', 'gray', 'hayes', 'king', 'lee'];

const getRandomName = () => {
    const firstName = firstNameList[Math.floor(Math.random() * firstNameList.length)];
    const lastName = lastNameList[Math.floor(Math.random() * lastNameList.length)];
    return firstName + Math.random().toString(36).slice(2, 5) + lastName;
};

console.log('[malq] name dictionary init');

const app = new Elysia();

const sessions = new Map<string, { provider: ProviderImpl; address: string }>();

const indexPath = path.join(import.meta.dirname, 'app', 'index.html');
const indexContent = fs.readFileSync(indexPath, 'utf-8');
const templatedIndex = indexContent.replace('{NUM_PROVIDERS}', providers.size.toString());
const servedIndex = Bun.env.DEMO_ENABLED ? templatedIndex : templatedIndex.replace(/<demo>[\s\S]*?<\/demo>/g, '');

app.get('/', () => new Response(servedIndex.replace('{DATE}', Date.now().toString()), { headers: { 'Content-Type': 'text/html' } }));
app.get('/robots.txt', () => new Response(fs.createReadStream(path.join(import.meta.dirname, 'app', 'robots.txt')), { headers: { 'Content-Type': 'text/plain' } }));
app.get('/manifest.json', () => new Response(fs.createReadStream(path.join(import.meta.dirname, 'app', 'manifest.json')), { headers: { 'Content-Type': 'application/json' } }));
app.get('/sitemap.xml', () => new Response(fs.createReadStream(path.join(import.meta.dirname, 'app', 'sitemap.xml')), { headers: { 'Content-Type': 'application/xml' } }));
app.get('/favicon.ico', () => new Response(fs.createReadStream(path.join(import.meta.dirname, 'app', 'icons', '32.png')), { headers: { 'Content-Type': 'image/png' } }));

const iconPath = path.join(import.meta.dirname, 'app', 'icons');

fs.readdirSync(iconPath).forEach((iconFile) => {
    if (iconFile.endsWith('.png'))
        app.get(`/icons/${iconFile}`, () => new Response(fs.createReadStream(path.join(iconPath, iconFile)), { headers: { 'Content-Type': 'image/png' } }));
});

app.get('/api/v1/session', async ({ query, server, request }) => {
    if (Bun.env.DEMO_ENABLED) {
        const token = query.token;
        if (!token) return new Response(JSON.stringify({ error: 'missing demo token; see /demo' }), { status: 401 });

        const entry = demoTokens.get(token);
        const clientIP = Bun.hash.xxHash3(server!.requestIP(request)?.address || '');

        if (!entry) return new Response(JSON.stringify({ error: 'invalid or expired demo challenge' }), { status: 401 });
        if (entry.ip !== clientIP) return new Response(JSON.stringify({ error: 'demo IP mismatch' }), { status: 403 });
        if (entry.expires < Date.now()) {
            demoTokens.delete(token);
            return new Response('Token expired', { status: 401 });
        }
        if (entry.remaining <= 0) return new Response(JSON.stringify({ error: 'demo token exhausted; generate a new one' }), { status: 403 });

        entry.remaining--;
        if (entry.remaining === 0) demoTokens.delete(token);
    }

    let provider: ProviderImpl;

    // MALQ_ONLY_PROVIDER pins malq to a single provider (e.g. "cherrion.top").
    // Useful when the upstream rejects known disposable domains and you want
    // to use a custom domain exclusively.
    if (query.provider && process.env.ALLOW_PROVIDER_SPECIFY === '1') {
        const specifiedProvider = providers.get(query.provider);
        if (!specifiedProvider) return new Response(JSON.stringify({ error: 'invalid provider specified' }), { status: 400 });
        provider = new specifiedProvider();
    } else if (configuredOnlyProvider) {
        const pinnedProvider = providers.get(configuredOnlyProvider);
        if (!pinnedProvider) return new Response(JSON.stringify({ error: `MALQ_ONLY_PROVIDER "${configuredOnlyProvider}" not loaded — check provider name` }), { status: 503 });
        provider = new pinnedProvider();
    } else {
        const randomProvider = Array.from(providers.values())[Math.floor(Math.random() * providers.size)];
        provider = new randomProvider();
    }

    const providerName = provider.constructor.name.replaceAll('$', '.');

    try {
        let address: string;
        if (provider.generateInbox) {
            address = await provider.generateInbox();
        } else {
            const randomDomain = Domains.getRandom(provider.constructor.name);
            address = `${getRandomName()}@${randomDomain}`;
            await provider.createInbox(address);
        }
        const token = crypto.randomUUID();

        sessions.set(token, { provider, address });

        setTimeout(() => sessions.delete(token), 2 * 60 * 1000);

        return { address, token, provider: providerName };
    } catch (e) {
        console.error(e);
        return new Response(JSON.stringify({ error: 'failed to get address from provider', provider: providerName }), { status: 500 });
    }
});

app.get('/api/v1/inbox/:address', async ({ params }) => {
    const token = params.address;
    const session = sessions.get(token);
    if (!session) return new Response(JSON.stringify({ error: 'invalid or expired session token' }), { status: 401 });

    try {
        const mail = await session.provider.getMail(session.address);
        // Guard against NaN/Infinity dates — providers that return
        // new Date(badString).getTime() produce NaN, which Bun's
        // DateTimeFormat serializer rejects with a RangeError.
        const sanitized = mail.map(m => ({ ...m, date: Number.isFinite(m.date) ? m.date : 0 }));
        return { address: session.address, mail: sanitized };
    } catch (e: any) {
        // Provider's getMail() crashed (broken API, changed format, etc.).
        // Return a structured error so stratus gets a readable message
        // instead of a bare 500 with a JS exception as the body.
        const msg = e?.message ?? String(e);
        return new Response(JSON.stringify({ error: msg }), { status: 500 });
    }
});

// ── inbound relay from the main Fastify server ─────────────────────────────
// The Cloudflare Email Worker can't reach localhost, so it POSTs to the
// public Fastify endpoint (/api/malq-inbound), which validates the shared
// secret and relays here.  This endpoint is loopback-only so no secret is
// needed at this layer.
app.post('/api/v1/inbound', async ({ body }) => {
    const mail = body as { from: string; to: string; subject: string; body: string };
    if (!mail?.from || !mail?.to || typeof mail.body !== 'string')
        return new Response(JSON.stringify({ error: 'missing fields' }), { status: 400 });
    storeMail({
        from: mail.from,
        to: mail.to,
        subject: mail.subject ?? '',
        body: mail.body,
        date: Date.now(),
    });
    return { ok: true };
});

if (Bun.env.DEMO_ENABLED) app.use(demoApp);

// Bound to loopback deliberately -- this API has no auth, and .listen(4400)
// alone defaults to 0.0.0.0, which would expose account-creation mail
// infrastructure to the whole internet. Only core.cjs on the same host talks
// to this.
app.listen({ port: 4400, hostname: '127.0.0.1' }, () => {
    console.log('[malq] on http://127.0.0.1:4400');
    console.log(`[malq] proxy ${process.env.PROXY ? 'enabled ' : 'disabled [CAUTION]'}`);
});
