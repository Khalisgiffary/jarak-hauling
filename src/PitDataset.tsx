import { useEffect, useMemo, useState } from "react";
import type { Icon, DivIcon } from "leaflet";
import { Download, Map as MapIcon, Search, Upload } from "lucide-react";
import { Marker, Polyline, Popup, useMap } from "react-leaflet";
import { ACCESS_TOLERANCE, calculatePitRoute, EMPTY_PIT, pitLatLng, type PitDataset, type PitKind,
  type PitRoad, type StringSegment } from "./surpac";

const storageKey = "minehaul-pit-kawasan-v1";
export function loadPit(): PitDataset {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (data && Array.isArray(data.loadingPoints) && Array.isArray(data.destinations) && Array.isArray(data.roads)) return data;
  } catch { /* An unavailable browser store starts with an empty dataset. */ }
  return EMPTY_PIT;
}

export function savePit(dataset: PitDataset) {
  localStorage.setItem(storageKey, JSON.stringify(dataset));
}

export type StrPreview = { kind: PitKind; features: StringSegment[]; issues: string[]; rejected: number };
export const pitLabels = { loadingPoints: "Loading Point", destinations: "Destination", roads: "Main Hauling Road" };
const group = (item: StringSegment) => `${item.number} · ${item.vertices[0].fields[0]?.trim().toUpperCase() || "(unlabelled)"}`;

export function StrImportDialog({ preview, dataset, cancel, confirm }: {
  preview: StrPreview; dataset: PitDataset; cancel: () => void; confirm: (dataset: PitDataset) => void;
}) {
  const [crs, setCrs] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [direction, setDirection] = useState<PitRoad["direction"] | "">("");
  const [status, setStatus] = useState<PitRoad["status"] | "">("");
  const [error, setError] = useState("");
  const { kind, features, issues } = preview;
  const seen = new Set(dataset[kind].map(({ id }) => id));
  const duplicates: StringSegment[] = [];
  const rejected = [...issues];
  let rejectedCount = preview.rejected;
  const valid = features.filter((item) => {
    if (seen.has(item.id)) { duplicates.push(item); return false; }
    seen.add(item.id);
    if (crs && item.vertices.some(({ x, y }) => x < 100000 || x > 900000 || y < 0 || y > 10000000)) {
      rejected.push(`${item.file}:${item.line} — Easting or northing outside the supported UTM range.`);
      rejectedCount++;
      return false;
    }
    return true;
  });
  const groups = new Map<string, number>();
  for (const item of valid) groups.set(group(item), (groups.get(group(item)) ?? 0) + 1);
  const picked = kind === "roads" ? valid.filter((item) => selected.includes(group(item))) : valid;
  const toggle = (value: string) => setSelected((items) => items.includes(value) ? items.filter((item) => item !== value) : [...items, value]);
  function submit() {
    if (!crs || !picked.length || (kind === "roads" && (!status || !direction))) return;
    try {
      if (kind === "roads" && status && direction) {
        confirm({ ...dataset, roads: [...dataset.roads, ...picked.map((item) => ({ ...item, status, direction }))] });
      } else if (kind !== "roads") confirm({ ...dataset, [kind]: [...dataset[kind], ...picked] });
    } catch {
      setError("Could not save these records in browser storage. Try importing a smaller batch.");
    }
  }
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) cancel(); }}>
    <section className="feature-modal pit-import" role="dialog" aria-modal="true" aria-label="Review STR import">
      <h2>Review STR import · {pitLabels[kind]}</h2>
      <p>{valid.length} eligible · {rejectedCount} rejected · {duplicates.length} duplicates · {picked.length} selected</p>
      <label>Source CRS and units
        <select value={crs} onChange={(event) => setCrs(event.target.value)}>
          <option value="">Confirm the CRS from your Surpac project</option>
          <option value="32751">WGS 84 / UTM 51S (EPSG:32751), metres</option>
        </select>
      </label>
      {kind === "roads" && groups.size > 0 && <>
        <fieldset className="pit-groups"><legend>Road groups by string number and label</legend>
          {[...groups].map(([label, count]) => <label key={label}><input type="checkbox" checked={selected.includes(label)}
            onChange={() => toggle(label)} /> {label} ({count} segments)</label>)}
        </fieldset>
        <label>Direction for selected roads <select value={direction} onChange={(event) => setDirection(event.target.value as typeof direction)}>
          <option value="">Confirm direction</option><option value="both">Two-way</option>
          <option value="forward">One-way, vertex order</option><option value="reverse">One-way, reverse vertex order</option>
        </select></label>
        <label>Status for selected roads <select value={status} onChange={(event) => setStatus(event.target.value as typeof status)}>
          <option value="">Confirm status</option><option value="open">Open</option><option value="closed">Closed</option><option value="inactive">Inactive</option>
        </select></label>
      </>}
      {picked.length > 0 && <ul className="pit-list">{picked.slice(0, 8).map((item) =>
        <li key={item.id}>{item.file}:{item.line} · #{item.number} · {item.label} · {item.vertices.length} vertices</li>)}</ul>}
      {(rejected.length > 0 || duplicates.length > 0) && <details><summary>Review issues and duplicates</summary>
        <ul className="pit-list">{rejected.map((problem, index) => <li key={index}>{problem}</li>)}{duplicates.map((item, index) =>
          <li key={`${item.id}:${index}`}>{item.file}:{item.line} — Segment ID already imported or repeated in this batch.</li>)}</ul>
      </details>}
      {error && <p role="alert">{error}</p>}
      <div className="modal-actions">
        <button className="button-outline" onClick={cancel}>Cancel import</button>
        <button className="button-primary" onClick={submit} disabled={!crs || !picked.length || (kind === "roads" && (!direction || !status))}>Confirm import</button>
      </div>
    </section>
  </div>;
}

export function PitMapLayers({ dataset, layers, route, loadingIcon, destinationIcon }: {
  dataset: PitDataset; layers: { loading: boolean; destinations: boolean; roads: boolean }; route: [number, number][];
  loadingIcon: Icon | DivIcon; destinationIcon: Icon | DivIcon;
}) {
  const map = useMap();
  const points = useMemo(() => ({
    loading: dataset.loadingPoints.map((item) => ({ item, position: pitLatLng(item.vertices[0]) })),
    destinations: dataset.destinations.map((item) => ({ item, position: pitLatLng(item.vertices[0]) })),
    roads: dataset.roads.map((item) => ({ item, positions: item.vertices.map(pitLatLng) })),
  }), [dataset]);
  useEffect(() => {
    const extent = [...points.loading.map(({ position }) => position), ...points.destinations.map(({ position }) => position),
      ...points.roads.flatMap(({ positions }) => positions)];
    if (extent.length) map.fitBounds(extent, { maxZoom: 17, padding: [24, 24] });
  }, [map, points]);
  useEffect(() => {
    if (route.length) map.fitBounds(route, { maxZoom: 17, padding: [24, 24] });
  }, [map, route]);
  return <>
    {layers.roads && points.roads.map(({ item, positions }) => <Polyline key={item.id} positions={positions}
      pathOptions={{ color: item.status === "open" ? "#e9ab36" : "#8390a1", weight: 4 }}><Popup>{item.label} · {item.status}</Popup></Polyline>)}
    {layers.loading && points.loading.map(({ item, position }) => <Marker key={item.id} position={position} icon={loadingIcon} alt="Loading Point"><Popup>Loading Point · {item.label}</Popup></Marker>)}
    {layers.destinations && points.destinations.map(({ item, position }) => <Marker key={item.id} position={position} icon={destinationIcon} alt="Destination"><Popup>Destination · {item.label}</Popup></Marker>)}
    {route.length > 1 && <Polyline positions={route} pathOptions={{ color: "#2584ff", weight: 6 }} />}
  </>;
}

export function PitCalculator({ dataset, setRoute, onCalculated }: {
  dataset: PitDataset; setRoute: (value: [number, number][]) => void;
  onCalculated: (from: StringSegment, to: StringSegment, result: NonNullable<ReturnType<typeof calculatePitRoute>>) => void;
}) {
  const [loading, setLoading] = useState("");
  const [destination, setDestination] = useState("");
  const [message, setMessage] = useState("");
  function calculate() {
    const from = dataset.loadingPoints.find((item) => item.id === loading);
    const to = dataset.destinations.find((item) => item.id === destination);
    if (!from || !to) return;
    const result = calculatePitRoute(from.vertices[0], to.vertices[0], dataset.roads);
    setRoute(result?.geometry ?? []);
    if (result) onCalculated(from, to, result);
    setMessage(result ? `Hauling distance: ${(result.distance / 1000).toFixed(3)} km. Offsets to road: ${result.access.map((value) => value.toFixed(1)).join(" / ")} m.` :
      `No connected Pit Kawasan route. Check road status, shared survey vertices, and point access within ${ACCESS_TOLERANCE} m.`);
  }
  const missing = [!dataset.loadingPoints.length && "Loading Point", !dataset.destinations.length && "Destination",
    !dataset.roads.length && "MHR"].filter(Boolean);
  const hasOpenRoad = dataset.roads.some((road) => road.status === "open");
  return <section className="panel calculator-panel pit-calculator">
    <div className="panel-heading"><div><p className="eyebrow">NETWORK ANALYSIS</p><h2>Distance calculator</h2></div></div>
    <label>Loading Point <select value={loading} onChange={(event) => { setLoading(event.target.value); setMessage(""); setRoute([]); }}>
      <option value="">Select loading point</option>{dataset.loadingPoints.map((item) => <option key={item.id} value={item.id}>{item.label} · {item.file}:{item.line}</option>)}</select></label>
    <label>Destination <select value={destination} onChange={(event) => { setDestination(event.target.value); setMessage(""); setRoute([]); }}>
      <option value="">Select destination</option>{dataset.destinations.map((item) => <option key={item.id} value={item.id}>{item.label} · {item.file}:{item.line}</option>)}</select></label>
    <button className="button-primary" disabled={!loading || !destination || !hasOpenRoad} onClick={calculate}>Calculate route</button>
    <p role="status">{missing.length ? `Import ${missing.join(" and ")} to calculate a route.` : !hasOpenRoad ? "An open MHR segment is needed to calculate a route." : message}</p>
  </section>;
}

export function PitDatabase({ kind, dataset, onImport, onShow, onExport }: {
  kind: PitKind; dataset: PitDataset; onImport: () => void; onShow: (point: [number, number]) => void;
  onExport: (rows: object[]) => void;
}) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const roads = kind === "roads";
  const records = dataset[kind].map((item) => {
    const point = item.vertices[0];
    const fields = point.fields.filter(Boolean);
    let length = 0;
    for (let i = 1; i < item.vertices.length; i++) {
      const a = item.vertices[i - 1], b = item.vertices[i];
      length += Math.hypot(b.x - a.x, b.y - a.y);
    }
    const source = `${item.file}:${item.line}`;
    return { id: item.id, name: item.label, string: item.number, source, details: fields.join(" · "),
      filter: "status" in item ? item.status : item.file, direction: "direction" in item ? item.direction : "",
      x: point.x, y: point.y, z: point.z, length, coordinates: pitLatLng(point) };
  });
  const filtered = records.filter((row) => (!filter || row.filter === filter) &&
    [row.name, row.string, row.source, row.details, row.filter].some((value) => value.toLowerCase().includes(search.trim().toLowerCase())));
  const headings = roads ? ["Name", "String", "Length (m)", "Direction", "Status", "Source", "Actions"] :
    ["Name", "String", "Easting", "Northing", "Elevation (m)", "CRS", "Source", "Actions"];
  const download = () => onExport(filtered.map((row) => roads ?
    { ID: row.id, Name: row.name, String: row.string, Length_m: row.length, Direction: row.direction, Status: row.filter, Source: row.source } :
    { ID: row.id, Name: row.name, String: row.string, Easting: row.x, Northing: row.y, Elevation_m: row.z, CRS: "EPSG:32751", Source: row.source }));
  return <section className="panel full-table-panel">
    <div className="database-toolbar">
      <div><p className="eyebrow">DATASET UTAMA</p><h2>{pitLabels[kind]} Database<span className="count-pill">{records.length}</span></h2></div>
      <div className="database-actions">
        <button className="button-outline" onClick={onImport}><Upload size={15} /> Import data</button>
        <button className="button-outline" disabled={!filtered.length} onClick={download}><Download size={15} /> Export</button>
      </div>
    </div>
    <div className="table-filters db-filters">
      <div className="table-search"><Search size={14} /><input aria-label={`Search ${pitLabels[kind]}`} placeholder={`Search ${pitLabels[kind].toLowerCase()}...`} value={search} onChange={(e) => setSearch(e.target.value)} /></div>
      <label>{roads ? "Status" : "Source file"} <select value={filter} onChange={(e) => setFilter(e.target.value)}>
        <option value="">All</option>{[...new Set(records.map((row) => row.filter))].sort().map((value) => <option key={value}>{value}</option>)}
      </select></label>
    </div>
    <div className="table-wrap database-table"><table>
      <thead><tr>{headings.map((heading) => <th key={heading}>{heading}</th>)}</tr></thead>
      <tbody>{filtered.length ? filtered.map((row) => <tr key={row.id}>
        <td className="distance-strong">{row.name}</td><td>{row.string}</td>
        {roads ? <><td>{row.length.toFixed(2)}</td><td>{row.direction === "both" ? "Two-way" : row.direction === "reverse" ? "One-way (reverse)" : "One-way"}</td><td>{row.filter}</td></> :
          <><td>{row.x.toFixed(3)}</td><td>{row.y.toFixed(3)}</td><td>{row.z.toFixed(3)}</td><td>EPSG:32751</td></>}
        <td>{row.source}</td><td><button className="icon-button" title="Show on map" onClick={() => onShow(row.coordinates)}><MapIcon size={15} /></button></td>
      </tr>) : <tr><td className="empty-table" colSpan={headings.length}>{records.length ?
        "No records match the current filters." : `Use Import data to add ${pitLabels[kind]} from a Surpac STR file.`}</td></tr>}</tbody>
    </table></div>
    <div className="table-pagination">Showing {filtered.length} of {records.length} records</div>
  </section>;
}
