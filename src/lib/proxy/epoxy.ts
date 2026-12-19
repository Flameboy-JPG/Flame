import EpoxyTransport, { type EpoxyOptions } from "@mercuryworkshop/epoxy-transport";

// Let's Encrypt's Gen Y root (2025). It is a normal publicly trusted root, but
// epoxy's bundled trust store predates it, so hosts that moved to a YE issuer
// can fail with InvalidCertificate(UnknownIssuer).
// Source: https://letsencrypt.org/certs/gen-y/root-ye.pem (SHA-256
// E1:4F:FC:AD:5B:00:25:73:10:06:CA:A4:3A:12:1A:22:D8:E9:70:0F:4F:B9:CF:85:2F:02:A7:08:AA:5D:56:66)
const EXTRA_ROOTS = [
`-----BEGIN CERTIFICATE-----
MIIB2TCCAWCgAwIBAgIRAKQCa6LvbHwg1AR+XmWmk4AwCgYIKoZIzj0EAwMwLjEL
MAkGA1UEBhMCVVMxDTALBgNVBAoTBElTUkcxEDAOBgNVBAMTB1Jvb3QgWUUwHhcN
MjUwOTAzMDAwMDAwWhcNNDUwOTAyMjM1OTU5WjAuMQswCQYDVQQGEwJVUzENMAsG
A1UEChMESVNSRzEQMA4GA1UEAxMHUm9vdCBZRTB2MBAGByqGSM49AgEGBSuBBAAi
A2IABDwS/6vhrcVqcbBo+wgdI3fwn9x7DNJJOY/lTOti0vkwuRN87RhEhTH17E7X
yFjWsPYhIPt/wzOqxTd2b+4ZJNy9ID04YywF9U5zasDVyGSNErVNtz8uSGh5izW8
7j77GaNCMEAwDgYDVR0PAQH/BAQDAgEGMA8GA1UdEwEB/wQFMAMBAf8wHQYDVR0O
BBYEFKPIJlqOoUzQNWP8myPIOq5W809WMAoGCCqGSM49BAMDA2cAMGQCMHhMr8N9
LdL1VQKs9BdV81r76eXRB6mtjuNjzk6/lBsPNToWLTDzGYgtQKO1jl63uAIwGV7m
onyF377c+MM1oqVNs17sgu7F9YKZwgLmVbeOMDbKAXHtKMDLbiGllCcs8f47
-----END CERTIFICATE-----
`,
];

/** Epoxy's error once its wisp socket has gone: "Wisp(MuxTaskEnded)", "WispMuxKilled". */
export function isDeadMux(err: unknown): boolean {
  return /MuxTaskEnded|MuxKilled|Multiplexor task ended/.test(String(err));
}

/**
 * The relay socket never opened: epoxy's wording for a relay that answered the
 * upgrade with a 403 (a ticket it did not accept) or a plain 200, or was not
 * there. Epoxy tries the same address again on the next request, so a refused
 * ticket stayed refused until the page reloaded.
 */
export function isRelayRefused(err: unknown): boolean {
  return /WebSocketConnectFailed|websocket did not open|Wisp WebSocket failed/i.test(String(err));
}

// A refused relay may only cost a new ticket this often, so a relay that is
// simply down does not turn every request into a ticket request.
const REFUSED_REFRESH_MS = 15_000;

export type TrustedEpoxyOptions = EpoxyOptions & {
  wisp: string;
  /** Optional dynamic Wisp URL resolver (attaches/refreshes an Ahki ticket on
   * init and reconnect). When `forceRefresh` is true, bypasses the cached ticket. */
  resolveWisp?: (forceRefresh?: boolean) => Promise<string>;
};

// EpoxyTransport only forwards a fixed list of options and has no way to add a
// root, so hook the one place it copies options onto the client.
export default class TrustedEpoxyTransport extends EpoxyTransport {
  private reconnecting: Promise<void> | null = null;
  private resolveWisp?: (forceRefresh?: boolean) => Promise<string>;
  private connectedAt = 0;
  private forceNextRefresh = false;
  private lastRefusedRefresh = 0;

  constructor(opts: TrustedEpoxyOptions) {
    super(opts);
    this.resolveWisp = opts.resolveWisp;
  }

  setopt(options: Parameters<EpoxyTransport["setopt"]>[0], opt: string) {
    super.setopt(options, opt);
    options.pem_files = EXTRA_ROOTS;
  }

  async init() {
    if (this.resolveWisp) {
      const force = this.forceNextRefresh;
      this.forceNextRefresh = false;
      this.wisp = await this.resolveWisp(force);
    }
    await super.init();
    this.connectedAt = Date.now();
  }

  // Epoxy never reopens its wisp socket. Once the socket drops (a network
  // change, a filter, the server restarting) every new connection fails with
  // MuxTaskEnded until the page reloads, which shows up as the next site or
  // tab never loading. init() builds a fresh client on the already-loaded
  // wasm; requests that fail together share the one rebuild.
  async request(...args: Parameters<EpoxyTransport["request"]>) {
    const client = this.client;
    try {
      return await super.request(...args);
    } catch (err) {
      // A stream body has been read and cannot be sent again.
      if (!(isDeadMux(err) || isRelayRefused(err)) || args[2] instanceof ReadableStream) throw err;
      await this.rebuild(client, err);
      return super.request(...args);
    }
  }

  private rebuild(dead: typeof this.client, err?: unknown) {
    if (this.client === dead) {
      // A socket that died within 10s likely hit a 403 rejected/expired ticket.
      if (this.connectedAt && Date.now() - this.connectedAt < 10_000) {
        this.forceNextRefresh = true;
      } else if (isRelayRefused(err) && Date.now() - this.lastRefusedRefresh > REFUSED_REFRESH_MS) {
        this.lastRefusedRefresh = Date.now();
        this.forceNextRefresh = true;
      }
      this.reconnecting ??= this.init().finally(() => (this.reconnecting = null));
    }
    return this.reconnecting;
  }

  // A proxied WebSocket cannot be retried, but its failure still rebuilds the
  // client so the page's next one connects.
  connect(...args: Parameters<EpoxyTransport["connect"]>) {
    const client = this.client;
    const onerror = args[6];
    args[6] = (error) => {
      if (isDeadMux(error) || isRelayRefused(error)) void this.rebuild(client, error);
      onerror(error);
    };
    return super.connect(...args);
  }
}
