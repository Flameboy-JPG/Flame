import { afterEach, expect, test } from 'bun:test';
import path from 'node:path';

const malqRoot = path.resolve(import.meta.dir, '..');
let child: ReturnType<typeof Bun.spawn> | null = null;

afterEach(async () => {
    child?.kill();
    await child?.exited;
    child = null;
});

async function readUntilListening(stream: ReadableStream<Uint8Array>, timeoutMs: number): Promise<string> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let output = '';
    const timeout = setTimeout(() => reader.cancel(), timeoutMs);

    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            output += decoder.decode(value, { stream: true });
            if (output.includes('[malq] on http://127.0.0.1:4400')) return output;
        }
    } finally {
        clearTimeout(timeout);
    }

    throw new Error(`malq did not listen within ${timeoutMs}ms:\n${output}`);
}

test('a pinned local provider starts without initializing third-party providers', async () => {
    child = Bun.spawn(['bun', 'src/main.ts'], {
        cwd: malqRoot,
        env: {
            ...process.env,
            MALQ_ONLY_PROVIDER: 'cherrion.top',
            ALLOW_PROVIDER_SPECIFY: '0',
        },
        stdout: 'pipe',
        stderr: 'pipe',
    });

    const output = await readUntilListening(child.stdout as ReadableStream<Uint8Array>, 5_000);

    expect(output).toContain('[malq] identified 1 providers');
});

test('an inbox token reads mail for the email address created by its session', async () => {
    child = Bun.spawn(['bun', 'src/main.ts'], {
        cwd: malqRoot,
        env: {
            ...process.env,
            MALQ_ONLY_PROVIDER: 'cherrion.top',
            ALLOW_PROVIDER_SPECIFY: '0',
        },
        stdout: 'pipe',
        stderr: 'pipe',
    });
    await readUntilListening(child.stdout as ReadableStream<Uint8Array>, 5_000);

    const session = await fetch('http://127.0.0.1:4400/api/v1/session').then(r => r.json()) as {
        address: string;
        token: string;
    };
    await fetch('http://127.0.0.1:4400/api/v1/inbound', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            from: 'verify@example.com',
            to: session.address,
            subject: 'Code 123456',
            body: 'Your code is 123456',
        }),
    });

    const inbox = await fetch(`http://127.0.0.1:4400/api/v1/inbox/${session.token}`).then(r => r.json()) as {
        mail: Array<{ to: string; subject: string }>;
    };

    expect(inbox.mail).toHaveLength(1);
    expect(inbox.mail[0]?.to).toBe(session.address);
    expect(inbox.mail[0]?.subject).toBe('Code 123456');
});
