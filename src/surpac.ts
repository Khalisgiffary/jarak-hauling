import proj4 from "proj4";

export type PitKind = "loadingPoints" | "destinations" | "roads";
export type Vertex = { x: number; y: number; z: number; fields: string[] };
export type StringSegment = {
  id: string; file: string; header: string; line: number; number: string; label: string; vertices: Vertex[];
};
export type PitRoad = StringSegment & { direction: "forward" | "reverse" | "both"; status: "open" | "closed" | "inactive" };
export type PitDataset = { loadingPoints: StringSegment[]; destinations: StringSegment[]; roads: PitRoad[] };
export const EMPTY_PIT: PitDataset = { loadingPoints: [], destinations: [], roads: [] };
export const PIT_CRS = "+proj=utm +zone=51 +south +datum=WGS84 +units=m +no_defs";
export const ACCESS_TOLERANCE = 15;

export function pitLatLng({ x, y }: Vertex): [number, number] {
  const [longitude, latitude] = proj4(PIT_CRS, "EPSG:4326", [x, y]);
  return [latitude, longitude];
}

export function parseStr(text: string, file: string, kind: PitKind) {
  const features: StringSegment[] = [];
  const issues: string[] = [];
  let rejected = 0;
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
  const issue = (line: number, reason: string) => issues.push(`${file}:${line} — ${reason}`);
  const control = /^\s*0\s*,/;
  if (/[\x00-\x08\x0E-\x1F\uFFFD]/.test(text) || !lines[0]?.trim() || !control.test(lines[1] ?? "")) {
    issue(1, "Expected a text STR export with a name header and a control record on line 2.");
    return { features, issues, rejected: 1 };
  }
  let segment: StringSegment | undefined;
  let ordinal = 0;
  let damaged = false;
  let ended = false;
  function finish() {
    if (damaged) rejected++;
    if (segment && !damaged) {
      const first = segment.vertices[0];
      const isLine = segment.vertices.some((vertex) => vertex.x !== first?.x || vertex.y !== first?.y);
      if (kind === "roads" ? !isLine || segment.vertices.some((vertex) => /^STA\b/i.test(vertex.fields[0])) : segment.vertices.length !== 1) {
        issue(segment.line, kind === "roads" ? "Expected a road line with distinct vertices. STA records are references." :
          `Expected a single point, found ${segment.vertices.length} vertices. Review this segment.`);
        rejected++;
      } else features.push(segment);
    }
    segment = undefined;
    damaged = false;
  }
  for (let index = 2; index < lines.length; index++) {
    const raw = lines[index].trim();
    if (!raw) continue;
    if (ended) { issue(index + 1, "Unexpected data after END."); continue; }
    const tokens = raw.match(/(?:^|,)(?:"(?:[^"]|"")*"|[^,"]*)/g) ?? [];
    const fields = tokens.map((token, i) => token.slice(i ? 1 : 0).trim().replace(/^"(.*)"$/, "$1").replace(/""/g, '"'));
    const [number, y, x, z, ...attributes] = fields;
    if (control.test(raw)) {
      finish();
      ended = /,\s*END\s*,?$/i.test(raw);
      continue;
    }
    if (segment && segment.number !== number && /^\d+$/.test(number ?? "")) finish();
    if (!/^\d+$/.test(number ?? "") || [x, y, z].some((value) => !value || !Number.isFinite(Number(value))) || tokens.join("") !== raw) {
      issue(index + 1, "Invalid string number or Y, X, Z record. The affected segment was rejected.");
      damaged = true;
      continue;
    }
    segment ??= { id: `${kind}:${file.toLowerCase()}:${number}:${++ordinal}`, file, header: lines[0], line: index + 1,
      number, label: attributes.filter(Boolean).slice(0, kind === "roads" ? 2 : 1).join(" · ") || `String ${number}`, vertices: [] };
    segment.vertices.push({ x: Number(x), y: Number(y), z: Number(z), fields: attributes });
  }
  if (!ended) {
    issue(lines.length, "Missing END control record. This file was rejected.");
    return { features: [], issues, rejected: rejected + Math.max(1, features.length) };
  }
  return { features, issues, rejected };
}

type Edge = { to: number; length: number; roadId: string };
function pitNetwork(roads: PitRoad[]) {
  const vertices: Vertex[] = [];
  const adjacency: Edge[][] = [];
  const byPosition = new Map<string, number>();
  function node(point: Vertex) {
    const key = `${point.x},${point.y},${point.z}`;
    const current = byPosition.get(key);
    if (current !== undefined) return current;
    const index = vertices.length;
    byPosition.set(key, index);
    vertices.push(point);
    adjacency.push([]);
    return index;
  }
  for (const road of roads.filter(({ status }) => status === "open")) {
    const indices = road.vertices.map(node);
    for (let i = 1; i < indices.length; i++) {
      const from = indices[i - 1], to = indices[i];
      if (from === to) continue;
      const a = vertices[from], b = vertices[to];
      const length = Math.hypot(a.x - b.x, a.y - b.y);
      if (road.direction !== "reverse") adjacency[from].push({ to, length, roadId: road.id });
      if (road.direction !== "forward") adjacency[to].push({ to: from, length, roadId: road.id });
    }
  }
  return { vertices, adjacency };
}

export function calculatePitRoute(from: Vertex, to: Vertex, roads: PitRoad[]) {
  const { vertices, adjacency } = pitNetwork(roads);
  const closest = (point: Vertex) => {
    let best = -1, distance = ACCESS_TOLERANCE;
    vertices.forEach((vertex, i) => {
      const gap = Math.hypot(vertex.x - point.x, vertex.y - point.y);
      if (gap <= distance && Math.abs(vertex.z - point.z) <= ACCESS_TOLERANCE) { best = i; distance = gap; }
    });
    return { node: best, distance };
  };
  const start = closest(from), end = closest(to);
  if (start.node < 0 || end.node < 0) return null;
  const best = new Map([[start.node, 0]]);
  const prev = new Map<number, { from: number; roadId: string }>();
  const pending = new Set([start.node]);
  while (pending.size) {
    let current = -1;
    for (const index of pending) if (current < 0 || best.get(index)! < best.get(current)!) current = index;
    if (current === end.node) break;
    pending.delete(current);
    for (const edge of adjacency[current]) {
      const distance = best.get(current)! + edge.length;
      if (distance >= (best.get(edge.to) ?? Infinity)) continue;
      best.set(edge.to, distance);
      prev.set(edge.to, { from: current, roadId: edge.roadId });
      pending.add(edge.to);
    }
  }
  const distance = best.get(end.node);
  if (distance === undefined) return null;
  const path = [end.node];
  const roadIds = new Set<string>();
  while (path[path.length - 1] !== start.node) {
    const step = prev.get(path[path.length - 1])!;
    roadIds.add(step.roadId);
    path.push(step.from);
  }
  return { distance, access: [start.distance, end.distance], roadIds: [...roadIds].reverse(),
    geometry: path.reverse().map((index) => pitLatLng(vertices[index])) };
}
