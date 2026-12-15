export function parseSnippet(raw) {
  const source = String(raw ?? '');
  const stops = [];
  let text = '';
  let cursor = 0;
  const token = /\$\{(\d+):([^}]*)\}|\$(\d+)/g;
  let match;
  while ((match = token.exec(source))) {
    text += source.slice(cursor, match.index);
    const n = Number(match[1] ?? match[3]);
    const placeholder = match[2] ?? '';
    const start = text.length;
    text += placeholder;
    stops.push({ n, start, end: text.length });
    cursor = match.index + match[0].length;
  }
  text += source.slice(cursor);
  stops.sort((a, b) => (a.n === 0 ? Infinity : a.n) - (b.n === 0 ? Infinity : b.n) || a.start - b.start);
  return { text, stops };
}

export function adjustSnippetStops(stops, { from, to, insertedLength, activeIndex = -1 }) {
  const delta = insertedLength - (to - from);
  return (stops || []).map((stop, index) => {
    if (index === activeIndex && from >= stop.start && from <= stop.end) {
      return { ...stop, end: Math.max(stop.start, stop.end + delta) };
    }
    if (stop.end <= from) return { ...stop };
    if (stop.start >= to) return { ...stop, start: stop.start + delta, end: stop.end + delta };
    if (stop.start <= from && stop.end >= to) return { ...stop, end: stop.end + delta };
    if (stop.start >= from && stop.end <= to) return { ...stop, end: stop.start + insertedLength };
    return { ...stop, end: Math.max(stop.start, stop.end + delta) };
  });
}

export function nextSnippetStop(stops, currentIndex) {
  const next = Number(currentIndex) + 1;
  return next >= 0 && next < (stops || []).length ? next : -1;
}

export function replaceFirstSnippetStop(parsed, selectedText) {
  const text = String(selectedText ?? '');
  const result = { text: parsed.text, stops: parsed.stops.map((stop) => ({ ...stop })) };
  if (!text) return result;
  const index = result.stops.findIndex((stop) => stop.n === 1);
  if (index < 0) return result;
  const target = result.stops[index];
  const previousLength = target.end - target.start;
  result.text = `${result.text.slice(0, target.start)}${text}${result.text.slice(target.end)}`;
  const delta = text.length - previousLength;
  result.stops = result.stops.map((stop, i) => i === index
    ? { ...stop, end: stop.start + text.length }
    : stop.start >= target.end ? { ...stop, start: stop.start + delta, end: stop.end + delta } : stop);
  return result;
}
