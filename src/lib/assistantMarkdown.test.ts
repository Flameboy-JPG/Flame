import { expect, test } from "bun:test";
import { escapeHtml, fenceHtml } from "./assistantMarkdown";

test("escapes everything that can break markup or an attribute", () => {
  expect(escapeHtml(`a & b < c > d "e" 'f'`)).toBe("a &amp; b &lt; c &gt; d &quot;e&quot; &#39;f&#39;");
});

test("a fence carries its language as a class", () => {
  expect(fenceHtml("x", "js")).toBe('<pre class="hljs"><code class="language-js">x</code></pre>');
  expect(fenceHtml("x", "")).toBe('<pre class="hljs"><code>x</code></pre>');
});

test("a hostile or odd language cannot escape the attribute or the XML", () => {
  const out = fenceHtml("x", `a" onclick="alert(1)&b<`);
  expect(out).toBe(
    '<pre class="hljs"><code class="language-a&quot; onclick=&quot;alert(1)&amp;b&lt;">x</code></pre>',
  );
  expect(out).not.toContain('" onclick');
});
