import { expect, test } from "bun:test";
import { binSpectrum, clearSpectrumReader, idleSpectrum, readSpectrum, setSpectrumReader } from "./spectrum";

test("bins fold into bars by their peak, and the top quarter is left out", () => {
  const bins = new Uint8Array(128);
  bins[0] = 200;
  bins[40] = 90;
  bins[120] = 255; // above the usable range
  const out = new Uint8Array(16);
  expect(binSpectrum(bins, out)).toBe(true);
  expect(out[0]).toBe(200);
  expect(Math.max(...out)).toBe(200);
  expect([...out]).toContain(90);
});

test("every bar reads at least one bin, even with more bars than bins", () => {
  const bins = new Uint8Array(8).fill(50);
  const out = new Uint8Array(40);
  expect(binSpectrum(bins, out)).toBe(true);
  expect([...out].every((v) => v === 50)).toBe(true);
});

test("silence is reported, so the widget can fall back", () => {
  expect(binSpectrum(new Uint8Array(128), new Uint8Array(16))).toBe(false);
});

test("the idle movement stays in range, moves, and leans left", () => {
  const a = new Uint8Array(48);
  const b = new Uint8Array(48);
  let left = 0;
  let right = 0;
  for (let t = 0; t < 20; t += 0.25) {
    idleSpectrum(a, t);
    for (let i = 0; i < 24; i++) left += a[i];
    for (let i = 24; i < 48; i++) right += a[i];
  }
  idleSpectrum(a, 1);
  idleSpectrum(b, 1.2);
  expect([...a]).not.toEqual([...b]);
  expect(left).toBeGreaterThan(right);
});

test("a reader is used while it hears something, and only its owner can take it off", () => {
  const out = new Uint8Array(4);
  const loud = (o: Uint8Array) => (o.fill(7), true);
  const deaf = () => false;
  setSpectrumReader(loud);
  readSpectrum(out, 0);
  expect([...out]).toEqual([7, 7, 7, 7]);
  // A graph torn down after its replacement registered must not unhook it.
  clearSpectrumReader(deaf);
  readSpectrum(out, 0);
  expect([...out]).toEqual([7, 7, 7, 7]);
  setSpectrumReader(deaf);
  readSpectrum(out, 3);
  const idle = new Uint8Array(4);
  idleSpectrum(idle, 3);
  expect([...out]).toEqual([...idle]);
  clearSpectrumReader(deaf);
});
