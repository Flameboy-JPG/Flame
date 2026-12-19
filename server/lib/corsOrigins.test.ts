import { expect, test } from "bun:test";
import { originAllowed, parseCorsOrigins } from "./corsOrigins";

test("exact origins stay exact", () => {
	const rules = parseCorsOrigins("https://cdn.jsdelivr.net/, https://cherri.b-cdn.net");
	expect(originAllowed(rules, "https://cdn.jsdelivr.net")).toBe(true);
	expect(originAllowed(rules, "https://cherri.b-cdn.net")).toBe(true);
	expect(originAllowed(rules, "https://evil.jsdelivr.net")).toBe(false);
	expect(originAllowed(parseCorsOrigins(""), "https://cdn.jsdelivr.net")).toBe(false);
});

test("@s3 covers every S3 URL shape", () => {
	const rules = parseCorsOrigins("@s3");
	for (const origin of [
		"https://s3.amazonaws.com",
		"https://s3.us-east-2.amazonaws.com",
		"https://s3-us-west-2.amazonaws.com",
		"https://s3.dualstack.eu-west-1.amazonaws.com",
		"https://my-bucket.s3.amazonaws.com",
		"https://my-bucket.s3.us-east-2.amazonaws.com",
		"https://my-bucket.s3-us-west-2.amazonaws.com",
		"https://my-bucket.s3.dualstack.us-east-2.amazonaws.com",
		"http://my-bucket.s3-website-us-east-1.amazonaws.com",
		"http://my-bucket.s3-website.eu-central-1.amazonaws.com",
	])
		expect([origin, originAllowed(rules, origin)]).toEqual([origin, true]);
});

test("a wildcard never crosses a label, scheme or host boundary", () => {
	const rules = parseCorsOrigins("@s3");
	for (const origin of [
		"https://evil.com",
		"https://s3.amazonaws.com.evil.com",
		"https://evil.com/.s3.amazonaws.com",
		"https://a.b.s3.amazonaws.com",
		"https://evil.com#.s3.amazonaws.com",
		"https://my-bucket.s3.amazonaws.com:8443",
		"http://my-bucket.s3.amazonaws.com",
		"https://my-bucket.execute-api.us-east-1.amazonaws.com",
		"null",
	])
		expect([origin, originAllowed(rules, origin)]).toEqual([origin, false]);
});
