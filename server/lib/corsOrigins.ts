/**
 * CORS_ORIGINS parsing, shared by both servers (index.ts and app.ts).
 *
 * Exact origins stay exact. Two additions exist for bucket-hosted builds, where
 * one deployment is reachable under many hostnames:
 *
 *   "*"   inside an origin matches part of ONE host label — never a dot, a
 *         slash or a colon — so "https://*.s3.amazonaws.com" covers every
 *         bucket but cannot be satisfied by "https://evil.com" in any spelling.
 *   "@s3" expands to every origin an AWS S3 bucket can be served from.
 *
 * Widening this is safe for the same reason credentials are off (see app.ts):
 * auth is a Bearer token the calling page must already hold, not a cookie the
 * browser attaches for it. CORS here keeps other sites from using the API from
 * a browser, it is not what protects accounts. Note that path-style S3
 * ("https://s3.amazonaws.com/<bucket>/") is one origin shared by every bucket
 * on AWS, so allowing it allows any S3-hosted page.
 */

// Bucket and region each sit in a "*". https for the REST endpoints
// (virtual-hosted, path-style, legacy dash-region, dualstack); http for the
// website endpoints, which have no TLS.
const S3_ORIGINS = [
	"https://s3.amazonaws.com",
	"https://s3.*.amazonaws.com",
	"https://s3-*.amazonaws.com",
	"https://s3.dualstack.*.amazonaws.com",
	"https://*.s3.amazonaws.com",
	"https://*.s3.*.amazonaws.com",
	"https://*.s3-*.amazonaws.com",
	"https://*.s3.dualstack.*.amazonaws.com",
	"http://*.s3-website-*.amazonaws.com",
	"http://*.s3-website.*.amazonaws.com",
];

export type OriginRule = string | RegExp;

export function parseCorsOrigins(raw: string | undefined): OriginRule[] {
	return (raw ?? "")
		.split(",")
		.map((entry) => entry.trim().replace(/\/+$/, ""))
		.filter(Boolean)
		.flatMap((entry) => (entry === "@s3" ? S3_ORIGINS : [entry]))
		.map((entry) =>
			entry.includes("*")
				? new RegExp(`^${entry.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[a-z0-9-]+")}$`, "i")
				: entry,
		);
}

export function originAllowed(rules: OriginRule[], origin: string): boolean {
	return rules.some((rule) => (typeof rule === "string" ? rule === origin : rule.test(origin)));
}
