import { useEffect, useRef, useState } from "react";
import { Play, Pause, Rewind, FastForward, Search, X, Clock, Calendar } from "lucide-react";

type Movie = { id: string; title: string; year?: string; runtime?: string };
const ROWS: { title: string; q: string }[] = [
  { title: "Popular classics", q: "collection:feature_films" },
  { title: "Newer free movies", q: "collection:feature_films AND year:[1960 TO 2026]" },
  { title: "Horror", q: "collection:feature_films AND subject:horror" },
  { title: "Sci-fi", q: "collection:feature_films AND subject:(science fiction)" },
  { title: "Comedy", q: "collection:feature_films AND subject:comedy" },
  { title: "Action & adventure", q: "collection:feature_films AND subject:adventure" },
  { title: "Drama", q: "collection:feature_films AND subject:drama" },
  { title: "Animation & anime-style cartoons", q: "collection:animationandcartoons AND mediatype:movies" },
  { title: "Classic TV shows", q: "collection:classic_tv AND mediatype:movies" },
  { title: "Kids & family", q: "collection:(feature_films OR animationandcartoons) AND subject:(family OR children)" },
  { title: "Tamil", q: "mediatype:movies AND language:tam" },
  { title: "Hindi", q: "mediatype:movies AND language:hin" },
  { title: "Spanish", q: "mediatype:movies AND language:spa" },
  { title: "French", q: "mediatype:movies AND language:fre" },
  { title: "Chinese", q: "mediatype:movies AND language:chi" },
  { title: "More movies", q: "collection:movies AND mediatype:movies" },
];
const cover = (id: string) => `https://archive.org/services/img/${id}`;
async function search(q: string, rows = 30): Promise<Movie[]> {
  const u = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(q)}&fl[]=identifier&fl[]=title&fl[]=year&fl[]=runtime&sort[]=downloads+desc&rows=${rows}&output=json`;
  const r = await fetch(u); const j = await r.json();
  return (j.response?.docs ?? []).filter((d:any)=>!/how to draw|sex|porn|nudist|nude|erotic|adult|doujinshi|hentai|sexy|nsfw|virgin change|savita|masturbation|anal|moan|ecchi|xxx|bikini|lingerie|harem|fanservice|pinup|pin-up|girl|girls|woman|women|female|body|skin|realistic skin|collection|hall of fame|sci-fi|^comedy films$|^silent films$|^film noir$|miscellaneous|chaplin|movies$|films$|german cinema|mommartz/i.test(d.title??"")).map((d: any) => ({ id: d.identifier, title: d.title ?? d.identifier, year: d.year ? String(d.year) : undefined, runtime: d.runtime }));
}
async function streamUrl(id: string): Promise<string | null> {
  const r = await fetch(`https://archive.org/metadata/${id}`); const j = await r.json();
  const files = (j.files ?? []).filter((f: any) => /\.(mp4|webm|ogv)$/i.test(f.name));
  files.sort((a: any, b: any) => (parseInt(a.size||"999999999") - parseInt(b.size||"999999999")));
  const f = files.find((x: any) => x.name.endsWith(".mp4")) ?? files[0];
  return f ? `https://archive.org/download/${id}/${encodeURIComponent(f.name)}` : null;
}
const fmt = (s: number) => !isFinite(s) ? "" : `${Math.floor(s / 3600)}:${String(Math.floor(s % 3600 / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export default function Movies() {
  const [rows, setRows] = useState<{ title: string; movies: Movie[] }[]>([]);
  const [query, setQuery] = useState(""); const [results, setResults] = useState<Movie[] | null>(null);
  const [sel, setSel] = useState<Movie | null>(null); const [src, setSrc] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false); const [fallback, setFallback] = useState(false); const [started, setStarted] = useState(false); const [time, setTime] = useState(0); const [dur, setDur] = useState(0); const [speed, setSpeed] = useState(1);
  const vid = useRef<HTMLVideoElement>(null);
  useEffect(() => { const c = sessionStorage.getItem("flame-movies-rows-v9"); if (c) setRows(JSON.parse(c));
    ROWS.forEach(async (r, i) => { const movies = await search(r.q, 200).catch(() => []); setRows(prev => { const next = [...prev]; next[i] = { title: r.title, movies }; sessionStorage.setItem("flame-movies-rows-v9", JSON.stringify(next.filter(Boolean))); return next; }); }); }, []);
  useEffect(() => { if (!query.trim()) { setResults(null); return; } const t = setTimeout(() => search(`collection:(feature_films OR animationandcartoons) AND title:(${query})`, 60).then(setResults).catch(() => setResults([])), 400); return () => clearTimeout(t); }, [query]);
  const open = (m: Movie) => { setSel(m); setSrc(null); setPlaying(false); setStarted(false); setFallback(false); };
  const play = () => { setStarted(true); setFallback(true); };
  const card = (m: Movie) => (
    <button key={m.id} onClick={() => open(m)} style={{ flex: "0 0 150px", width: 150, overflow: "hidden", textAlign: "left", verticalAlign: "top", background: "none", border: "none", cursor: "pointer", padding: 0 }}>
      <img src={cover(m.id)} alt={m.title} loading="lazy" style={{ width: 150, height: 210, objectFit: "cover", borderRadius: 12, display: "block", background: "#222" }} />
      <div style={{ color: "var(--bright-text,#fff)", fontSize: 13, fontWeight: 600, marginTop: 6, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 150 }}>{m.title}</div>
    </button>);
  if (sel) return (
    <div style={{ height: "100%", overflow: "auto", padding: 24, boxSizing: "border-box" }}>
      <button onClick={() => setSel(null)} style={{ color: "var(--bright-text,#fff)", background: "none", border: "none", cursor: "pointer", marginBottom: 12 }}>← Back to Movies</button>
      {!started ? (
        <div style={{ display: "flex", gap: 28, flexWrap: "wrap" }}>
          <img src={cover(sel.id)} alt={sel.title} style={{ width: 300, height: 420, objectFit: "cover", borderRadius: 16 }} />
          <div style={{ maxWidth: 520 }}>
            <h1 style={{ color: "var(--bright-text,#fff)", fontSize: 36, margin: "8px 0" }}>{sel.title}</h1>
            <div style={{ color: "var(--text-muted,#aaa)", display: "flex", gap: 18, marginBottom: 24 }}>
              {sel.year && <span><Calendar size={15} /> {sel.year}</span>}{sel.runtime && <span><Clock size={15} /> {sel.runtime}</span>}
            </div>
            <iframe title="preload" src={`https://archive.org/embed/${sel.id}`} style={{ display: "none" }} />
            <button onClick={play} style={{ display: "flex", alignItems: "center", gap: 10, background: "#e11d2e", color: "#fff", border: "none", borderRadius: 999, padding: "14px 34px", fontSize: 18, fontWeight: 700, cursor: "pointer" }}><Play fill="#fff" /> Play</button>
                      </div>
        </div>) : (
        <div>
          {fallback ? <iframe title={sel.title} src={`https://archive.org/embed/${sel.id}?autoplay=1`} style={{ width: "100%", height: "calc(100vh - 220px)", border: "none", borderRadius: 12, background: "#000" }} allowFullScreen /> : <video ref={vid} onError={() => setFallback(true)} src={src ?? undefined} poster={cover(sel.id)} preload="auto" autoPlay onTimeUpdate={e => setTime(e.currentTarget.currentTime)} onLoadedMetadata={e => setDur(e.currentTarget.duration)} onClick={() => playing ? vid.current?.pause() : vid.current?.play()} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} style={{ width: "100%", height: "calc(100vh - 220px)", background: "#000", borderRadius: 12 }} />}
          <input type="range" min={0} max={dur || 0} value={time} onChange={e => { if (vid.current) vid.current.currentTime = +e.target.value; }} style={{ width: "100%", accentColor: "#e11d2e" }} />
          <div style={{ display: "flex", alignItems: "center", gap: 14, color: "#fff", background: "linear-gradient(180deg,#1a0505,#000)", border: "1px solid #7f1d1d", borderRadius: 16, padding: "12px 16px", marginTop: 8, boxShadow: "0 0 24px rgba(225,29,46,.35)" }}>
            <button aria-label="Back 10 seconds" onClick={() => vid.current && (vid.current.currentTime -= 10)} style={btn}><Rewind /></button>
            <button aria-label={playing ? "Pause" : "Play"} onClick={() => playing ? vid.current?.pause() : vid.current?.play()} style={btn}>{playing ? <Pause /> : <Play />}</button>
            <button aria-label="Forward 10 seconds" onClick={() => vid.current && (vid.current.currentTime += 10)} style={btn}><FastForward /></button>
            <span>{fmt(time)} / {fmt(dur)}</span>
            <select value={speed} onChange={e => { setSpeed(+e.target.value); if (vid.current) vid.current.playbackRate = +e.target.value; }} style={{ background: "#222", color: "#fff", borderRadius: 8, padding: 6 }}>
              {[0.5, 0.75, 1, 1.25, 1.5, 2].map(s => <option key={s} value={s}>{s}x</option>)}
            </select>
            <span style={{ fontWeight: 700 }}>{sel.title} {sel.year ? `(${sel.year})` : ""}</span>
          </div>
        </div>)}
    </div>);
  return (
    <div style={{ height: "100%", overflow: "auto", padding: 24, boxSizing: "border-box" }}>
      <h1 style={{ color: "var(--bright-text,#fff)", margin: "0 0 4px" }}>Movies</h1>
            <label style={{ display: "flex", alignItems: "center", gap: 8, background: "var(--bg-2,#1a1a1a)", borderRadius: 999, padding: "10px 16px", maxWidth: 560, marginBottom: 24 }}>
        <Search size={18} color="#aaa" /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search movies…" style={{ flex: 1, background: "none", border: "none", outline: "none", color: "#fff", fontSize: 15 }} />
        {query && <X size={16} color="#aaa" onClick={() => setQuery("")} style={{ cursor: "pointer" }} />}
      </label>
      {results ? <div style={{ display: "flex", flexWrap: "wrap", gap: 16 }}>{results.length ? results.map(card) : <p style={{ color: "#aaa" }}>No movies found.</p>}</div>
        : rows.length === 0 ? <p style={{ color: "#aaa" }}>Loading covers…</p>
        : rows.map(r => r?.movies?.length > 0 && (
          <section key={r.title} style={{ marginBottom: 28 }}>
            <h2 style={{ color: "var(--bright-text,#fff)", fontSize: 20 }}>{r.title}</h2>
            <div style={{ display: "flex", gap: 16, overflowX: "auto", alignItems: "flex-start", paddingBottom: 8 }}>{r.movies.map(card)}</div>
          </section>))}
    </div>);
}
const btn: React.CSSProperties = { background: "#222", color: "#fff", border: "none", borderRadius: 999, width: 44, height: 44, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer" };
