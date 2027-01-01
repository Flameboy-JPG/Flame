import { useEffect, useState } from "react";
import { Search, X, BookOpen, Calendar } from "lucide-react";
type Book = { id: string; title: string; year?: string };
const ROWS = [
  { title: "Popular manga & comics", q: "mediatype:texts AND subject:manga" },
  { title: "Graphic novels", q: "mediatype:texts AND subject:(graphic novel)" },
  { title: "Comics", q: "collection:comics AND mediatype:texts" },
  { title: "Japanese", q: "mediatype:texts AND subject:manga AND language:jpn" },
  { title: "English", q: "mediatype:texts AND subject:manga AND language:eng" },
  { title: "Action", q: "mediatype:texts AND subject:(manga AND action)" },
  { title: "Fantasy", q: "mediatype:texts AND subject:(comics AND fantasy)" },
  { title: "Sci-fi", q: "mediatype:texts AND subject:(comics AND science fiction)" },
  { title: "Horror comics", q: "mediatype:texts AND subject:(comics AND horror)" },
  { title: "Classic comics", q: "collection:golden_age_comics AND mediatype:texts" },
  { title: "Kids comics", q: "mediatype:texts AND subject:(comics AND children)" },
  { title: "More books", q: "collection:comicbooks AND mediatype:texts" },
  { title: "Adventure", q: "mediatype:texts AND subject:(comics AND adventure)" },
  { title: "Romance", q: "mediatype:texts AND subject:(manga AND romance)" },
  { title: "Comedy", q: "mediatype:texts AND subject:(comics AND comedy)" },
  { title: "All manga", q: "subject:manga AND mediatype:texts" },
];
const cover = (id: string) => `https://archive.org/services/img/${id}`;
async function search(q: string, rows = 200): Promise<Book[]> {
  const u = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(q)}&fl[]=identifier&fl[]=title&fl[]=year&sort[]=downloads+desc&rows=${rows}&output=json`;
  const r = await fetch(u); const j = await r.json();
  return (j.response?.docs ?? []).filter((d:any)=>!/how to draw|sex|porn|nudist|nude|erotic|adult|doujinshi|hentai|sexy|nsfw|virgin change|savita|masturbation|anal|moan|ecchi|xxx|bikini|lingerie|harem|fanservice|pinup|pin-up|girl|girls|woman|women|female|body|skin|realistic skin/i.test(d.title??"")).map((d: any) => ({ id: d.identifier, title: d.title ?? d.identifier, year: d.year ? String(d.year) : undefined }));
}
export default function Manga() {
  const [rows, setRows] = useState<{ title: string; books: Book[] }[]>([]);
  const [query, setQuery] = useState(""); const [results, setResults] = useState<Book[] | null>(null);
  const [sel, setSel] = useState<Book | null>(null); const [reading, setReading] = useState(false);
  useEffect(() => { const c = sessionStorage.getItem("flame-manga-rows-v5"); if (c) setRows(JSON.parse(c));
    ROWS.forEach(async (r, i) => { const books = await search(r.q).catch(() => []); setRows(prev => { const next = [...prev]; next[i] = { title: r.title, books }; sessionStorage.setItem("flame-manga-rows-v5", JSON.stringify(next.filter(Boolean))); return next; }); }); }, []);
  useEffect(() => { if (!query.trim()) { setResults(null); return; } const t = setTimeout(() => search(`mediatype:texts AND (subject:manga OR subject:comics) AND title:(${query})`, 200).then(setResults).catch(() => setResults([])), 400); return () => clearTimeout(t); }, [query]);
  const card = (b: Book) => (
    <button key={b.id} onClick={() => { setSel(b); setReading(false); }} style={{ flex: "0 0 150px", width: 150, overflow: "hidden", textAlign: "left", verticalAlign: "top", background: "none", border: "none", cursor: "pointer", padding: 0 }}>
      <img src={cover(b.id)} alt={b.title} loading="lazy" style={{ width: 150, height: 210, objectFit: "cover", borderRadius: 12, display: "block", background: "#222" }} />
      <div style={{ color: "var(--bright-text,#fff)", fontSize: 13, fontWeight: 600, marginTop: 6, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 150 }}>{b.title}</div>
      <div style={{ color: "var(--text-muted,#aaa)", fontSize: 12 }}>{b.year ?? ""}</div>
    </button>);
  if (sel) return (
    <div style={{ height: "100%", overflow: "auto", padding: 24, boxSizing: "border-box" }}>
      <button onClick={() => setSel(null)} style={{ color: "var(--bright-text,#fff)", background: "none", border: "none", cursor: "pointer", marginBottom: 12 }}>← Back to Manga</button>
      {!reading ? (
        <div style={{ display: "flex", gap: 28, flexWrap: "wrap" }}>
          <img src={cover(sel.id)} alt={sel.title} style={{ width: 300, height: 420, objectFit: "cover", borderRadius: 16 }} />
          <div style={{ maxWidth: 520 }}>
            <h1 style={{ color: "var(--bright-text,#fff)", fontSize: 34, margin: "8px 0" }}>{sel.title}</h1>
            {sel.year && <div style={{ color: "var(--text-muted,#aaa)", marginBottom: 24 }}><Calendar size={15} /> {sel.year}</div>}
            <button onClick={() => setReading(true)} style={{ display: "flex", alignItems: "center", gap: 10, background: "#e11d2e", color: "#fff", border: "none", borderRadius: 999, padding: "14px 34px", fontSize: 18, fontWeight: 700, cursor: "pointer" }}><BookOpen /> Read</button>
          </div>
        </div>) : (
        <div>
          <h2 style={{ color: "var(--bright-text,#fff)", marginTop: 0 }}>{sel.title}</h2>
          <iframe title={sel.title} src={`https://archive.org/embed/${sel.id}`} style={{ width: "100%", height: "calc(100vh - 210px)", border: "1px solid #7f1d1d", borderRadius: 16, background: "#111" }} allowFullScreen />
        </div>)}
    </div>);
  return (
    <div style={{ height: "100%", overflow: "auto", padding: 24, boxSizing: "border-box" }}>
      <h1 style={{ color: "var(--bright-text,#fff)", margin: "0 0 16px" }}>Manga</h1>
      <label style={{ display: "flex", alignItems: "center", gap: 8, background: "var(--bg-2,#1a1a1a)", borderRadius: 999, padding: "10px 16px", maxWidth: 560, marginBottom: 24 }}>
        <Search size={18} color="#aaa" /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search manga…" style={{ flex: 1, background: "none", border: "none", outline: "none", color: "#fff", fontSize: 15 }} />
        {query && <X size={16} color="#aaa" onClick={() => setQuery("")} style={{ cursor: "pointer" }} />}
      </label>
      {results ? <div style={{ display: "flex", flexWrap: "wrap", gap: 16 }}>{results.length ? results.map(card) : <p style={{ color: "#aaa" }}>No manga found.</p>}</div>
        : rows.length === 0 ? <p style={{ color: "#aaa" }}>Loading covers…</p>
        : rows.map(r => r?.books?.length > 0 && (
          <section key={r.title} style={{ marginBottom: 28 }}>
            <h2 style={{ color: "var(--bright-text,#fff)", fontSize: 20 }}>{r.title}</h2>
            <div style={{ display: "flex", gap: 16, overflowX: "auto", alignItems: "flex-start", paddingBottom: 8 }}>{r.books.map(card)}</div>
          </section>))}
    </div>);
}
