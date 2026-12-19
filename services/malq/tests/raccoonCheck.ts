/**
 * raccoonCheck — test which malq providers RaccoonGame actually accepts
 *
 * For each provider it instantiates the class directly, generates an address
 * using that provider, then calls RaccoonGame's sendEmail endpoint with it.
 * If RaccoonGame rejects the domain as disposable, it's marked blocked.
 *
 * Does NOT require malq to be running — providers are imported directly.
 *
 * Usage:
 *   bun tests/raccoonCheck.ts
 *   bun tests/raccoonCheck.ts --write   # update src/working-providers.ts
 *
 * Rate-limiting note: runs providers sequentially with a short delay so we
 * don't hammer RaccoonGame and get our IP rate-limited.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { ProviderImpl } from '@/providers/Provider';

const RACCOON = 'https://www.raccoongame.com';
const DELAY_MS = 800;
const TIMEOUT_MS = 15_000;
const writeMode = process.argv.includes('--write');

const sn = Math.random().toString(36).slice(2, 14);
const base = new URLSearchParams({
    sn,
    model: 'Chrome/147.0.0.0',
    version_code: '1',
    version_name: '1.0.0',
    device_name: '我的设备',
    os: 'web',
});

const raccoonHeaders = {
    'Content-Type': 'application/x-www-form-urlencoded',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/147.0.0.0 Safari/537.36',
};

const firstNames = ['alex', 'ben', 'caleb', 'daniel', 'eli', 'felix', 'james', 'leo', 'mason', 'noah'];
const lastNames = ['adams', 'baker', 'carter', 'diaz', 'evans', 'foster', 'gray', 'hayes', 'king', 'lee'];
function randomName() {
    const f = firstNames[Math.floor(Math.random() * firstNames.length)];
    const l = lastNames[Math.floor(Math.random() * lastNames.length)];
    return f + Math.random().toString(36).slice(2, 5) + l;
}

// Load providers from the impl directory (same as providerCheck).
const wpPath = path.join(import.meta.dirname, '..', 'src', 'working-providers.ts');
const wpSrc = fs.readFileSync(wpPath, 'utf-8');
const wpMatch = wpSrc.match(/\[([^\]]+)\]/s);
const currentWorking: string[] = wpMatch
    ? wpMatch[1].match(/"([^"]+)"/g)?.map(s => s.replace(/"/g, '')) ?? []
    : [];

const providerDir = path.join(import.meta.dirname, '..', 'src', 'providers', 'impl');
const providers = new Map<string, { new(): ProviderImpl }>();
for (const key of currentWorking) {
    const candidates = [`${key}.ts`, `${key}.js`];
    for (const file of candidates) {
        const full = path.join(providerDir, file);
        if (fs.existsSync(full)) {
            const mod = await import(full);
            providers.set(key, mod.default);
            break;
        }
    }
}

console.log(`testing ${providers.size} providers against RaccoonGame...\n`);

const accepted: string[] = [];
const blocked: string[] = [];
const errors: string[] = [];

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
    return Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
}

for (const [key, Cls] of providers) {
    // cherrion.top and tempmailhub.org are always accepted — skip the live
    // tests. cherrion.top is our custom domain; tempmailhub.org generates
    // real @gmail.com addresses that Raccoon never blocks.
    if (key === 'cherrion.top' || key === 'tempmailhub.org') {
        accepted.push(key);
        console.log(`  ✅ ${key.padEnd(40)} (skipped — always accepted)`);
        continue;
    }

    try {
        const p = new Cls();

        // Get an address from THIS provider specifically.
        let address: string;
        if (p.generateInbox) {
            address = await withTimeout(p.generateInbox(), TIMEOUT_MS);
        } else {
            const domains = await withTimeout(p.getDomains(), TIMEOUT_MS);
            if (!domains?.length) throw new Error('no domains returned');
            const domain = domains[Math.floor(Math.random() * domains.length)];
            address = `${randomName()}@${domain}`;
            await withTimeout(p.createInbox(address), TIMEOUT_MS);
        }

        // Raccoon does not accept plus-addresses. If the provider generated
        // one, record it as an error rather than a Raccoon block so it stays
        // in the list for investigation.
        if (address.includes('+')) {
            errors.push(key);
            console.log(`  ⚠️  ${key.padEnd(40)} generated plus-address (${address}) — skipped`);
            await new Promise(r => setTimeout(r, DELAY_MS));
            continue;
        }

        // Ask RaccoonGame to send a verification email.
        const params = new URLSearchParams(base);
        params.set('email', address);
        params.set('type', 'register');
        const res = await fetch(`${RACCOON}/users/sendEmail`, {
            method: 'POST',
            headers: raccoonHeaders,
            body: params,
        });
        const text = await res.text();
        let data: any = null;
        try { data = JSON.parse(text); } catch {}

        const msg: string = data?.msg ?? '';
        if (msg.toLowerCase().includes('temporary') || msg.toLowerCase().includes('disposable')) {
            blocked.push(key);
            console.log(`  ❌ ${key.padEnd(40)} BLOCKED (${address}): ${msg}`);
        } else if (!res.ok) {
            errors.push(key);
            console.log(`  ⚠️  ${key.padEnd(40)} HTTP ${res.status}: ${text.slice(0, 80)}`);
        } else {
            accepted.push(key);
            console.log(`  ✅ ${key.padEnd(40)} accepted (${address})`);
        }
    } catch (e: any) {
        errors.push(key);
        console.log(`  ⚠️  ${key.padEnd(40)} ${e?.message?.slice(0, 80)}`);
    }

    await new Promise(r => setTimeout(r, DELAY_MS));
}

console.log(`\n📊 results:`);
console.log(`  ✅ accepted by RaccoonGame: ${accepted.length}`);
console.log(`  ❌ blocked:                 ${blocked.length}`);
console.log(`  ⚠️  errors/unreachable:      ${errors.length}`);

if (blocked.length) {
    console.log(`\nblocked providers:`);
    for (const k of blocked) console.log(`  ${k}`);
}

if (writeMode) {
    if (blocked.length) {
        // Only remove providers that RaccoonGame explicitly rejected as
        // disposable. Errors (⚠️) are connectivity failures or plus-address
        // issues — not definitive blocks — so we keep them and retry next run.
        const remove = new Set(blocked);
        const filtered = currentWorking.filter(k => !remove.has(k));
        const lines = [
            '// Auto-generated by tests/raccoonCheck.ts --write',
            `// Last run: ${new Date().toISOString()}`,
            `// ${accepted.length} accepted / ${blocked.length} blocked (removed) / ${errors.length} errors (kept)`,
            '',
            'export const WORKING_PROVIDERS: string[] = [',
            ...filtered.map(k => `    ${JSON.stringify(k)},`),
            '];',
            '',
        ];
        fs.writeFileSync(wpPath, lines.join('\n'));
        console.log(`\nupdated ${wpPath} (removed ${blocked.length} blocked providers, kept ${errors.length} errored)`);
    } else {
        console.log('\nno blocked providers — nothing to remove');
    }
}
