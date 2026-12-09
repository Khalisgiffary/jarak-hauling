import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  MapContainer, Marker, Polygon, Polyline, Popup, ScaleControl, TileLayer, useMap, useMapEvents
} from "react-leaflet";
import L, { type LatLngExpression } from "leaflet";
import { loadPit, savePit, PitCalculator, PitDatabase, PitMapLayers, StrImportDialog, type StrPreview } from "./PitDataset";
import { parseStr } from "./surpac";
import { OrthophotoControls, OrthophotoLayer, useOrthophoto } from "./orthophoto";
import {
  Activity, ArrowDown, ArrowDownUp, ArrowRight, BarChart3, Bell, Boxes, CalendarDays,
  Check, ChevronDown, ChevronLeft, ChevronRight, CircleHelp, ClipboardList, Clock3,
  Compass, Download, FileSpreadsheet, Filter, Gauge, Layers2, LocateFixed, Map as MapIcon,
  MapPinned, Menu, MoreHorizontal, Mountain, Navigation, Pencil, Plus, Search, Settings,
  ShieldCheck, Upload, Waypoints, X, ZoomIn, ZoomOut
} from "lucide-react";

type Point = { id: string; name: string; node: number; x: number; y: number; elevation: number; area: string; status: "Active" | "Inactive"; type?: string };
type Road = { id: string; name: string; start: number; end: number; width: number; grade: number; speed: number; direction: "Two-way" | "One-way"; status: "Open" | "Closed" | "Inactive"; coordinates: [number, number][] };
type RouteRecord = { id: string; loadingId: string; destinationId: string; roadId: string; requiredRoadId?: string; distance: number; distance3d: number; date: string; status: "Valid" | "Disconnected"; roadIds: string[]; geometry: [number, number][] };
type Page = "Dashboard" | "Hauling Distance" | "Loading Point" | "Destination" | "Main Hauling Road" | "Map Viewer" | "Reports" | "Settings" | "Distance Matrix";
type FeatureType = "loadingPoints" | "destinations" | "roads";

const CENTER: [number, number] = [-3.88, 121.79];
const STORAGE_KEY = "minehaul-demo-v1";
const green = "#22a36a";
const red = "#e2565a";
const blue = "#2584ff";
const DistanceChart = lazy(() => import("./DistanceChart"));

function xyToLatLng(x: number, y: number): [number, number] {
  const lat = CENTER[0] + y / 111320;
  const lng = CENTER[1] + x / (111320 * Math.cos(CENTER[0] * Math.PI / 180));
  return [lat, lng];
}

function segmentGeometry(start: number, end: number, nodes: { x: number; y: number }[]): [number, number][] {
  const first = nodes[start];
  const last = nodes[end];
  const dx = last.x - first.x;
  const dy = last.y - first.y;
  const length = Math.hypot(dx, dy) || 1;
  const px = -dy / length;
  const py = dx / length;
  return [0, 0.25, 0.5, 0.75, 1].map((t) => {
    const bend = Math.sin(Math.PI * t) * 55;
    return xyToLatLng(first.x + dx * t + px * bend, first.y + dy * t + py * bend);
  });
}

function haversine(a: [number, number], b: [number, number]): number {
  const rad = (v: number) => v * Math.PI / 180;
  const dLat = rad(b[0] - a[0]);
  const dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 6371008.8 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function geometryLength(points: [number, number][]): number {
  return points.slice(1).reduce((sum, point, index) => sum + haversine(points[index], point), 0);
}

function parseCsv(text: string): Record<string, unknown>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const character = text[i];
    if (quoted) {
      if (character === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (character === '"') quoted = false;
      else field += character;
    } else if (character === '"' && field.length === 0) quoted = true;
    else if (character === ",") { row.push(field); field = ""; }
    else if (character === "\n" || character === "\r") {
      if (character === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += character;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  const headers = rows.shift()?.map((header) => header.replace(/^\uFEFF/, "").trim()) ?? [];
  return rows.filter((values) => values.some((value) => value.trim())).map((values) =>
    Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""]))
  );
}

function buildDemo() {
  const nodeXY = Array.from({ length: 19 }, (_, i) => [i * 2100, Math.sin(i * 0.8) * 90] as [number, number]);
  const nodes = nodeXY.map(([x, y], i) => ({ id: i, x, y, elevation: 80 + i * 2.2 + Math.sin(i) * 4 }));
  const roads: Road[] = Array.from({ length: 18 }, (_, i) => {
    const [x1, y1] = nodeXY[i];
    const [x2, y2] = nodeXY[i + 1];
    const lengthTarget = i < 3 ? 2280 : 2100 + (i % 4) * 95;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const norm = Math.hypot(dx, dy) || 1;
    const px = -dy / norm;
    const py = dx / norm;
    let low = 0;
    let high = 3000;
    for (let k = 0; k < 30; k++) {
      const amplitude = (low + high) / 2;
      const coords = [0, 0.2, 0.5, 0.8, 1].map((t) => {
        const bend = Math.sin(Math.PI * t) * amplitude;
        return xyToLatLng(x1 + dx * t + px * bend, y1 + dy * t + py * bend);
      });
      if (geometryLength(coords) < lengthTarget) low = amplitude;
      else high = amplitude;
    }
    const amplitude = (low + high) / 2;
    const coordinates = [0, 0.2, 0.5, 0.8, 1].map((t) => {
      const bend = Math.sin(Math.PI * t) * amplitude;
      return xyToLatLng(x1 + dx * t + px * bend, y1 + dy * t + py * bend);
    });
    return {
      id: `MHR-${String(i + 1).padStart(2, "0")}`, name: `Main Hauling Road ${String(i + 1).padStart(2, "0")}`,
      start: i, end: i + 1, width: 18 + i % 4 * 2, grade: 2 + i % 5 * 0.6,
      speed: 30 + i % 3 * 5, direction: "Two-way", status: "Open", coordinates
    };
  });
  const loadingPoints: Point[] = Array.from({ length: 28 }, (_, i) => {
    const node = i === 2 ? 3 : Math.min(18, Math.floor(i * 18 / 27));
    const [x, y] = nodeXY[node];
    return {
      id: `LP-${String(i + 1).padStart(2, "0")}`, name: `Loading Point ${String(i + 1).padStart(2, "0")}`,
      node, x, y, elevation: nodes[node].elevation + (i % 3) * 1.5, area: `Pit ${String.fromCharCode(65 + i % 5)}`, status: "Active"
    };
  });
  const destinations: Point[] = Array.from({ length: 12 }, (_, i) => {
    const node = Math.round(i * 18 / 11);
    const [x, y] = nodeXY[node];
    const names = ["North Stockpile", "ROM Pad", "Waste Dump East", "Ore Processing Plant", "Jetty", "Disposal Area", "South Stockpile", "ROM West", "Waste Dump South", "Crushing Plant", "Jetty East", "Disposal Area 2"];
    const types = ["Stockpile", "ROM", "Waste Dump", "Ore Processing Plant", "Jetty", "Disposal Area"];
    return {
      id: `DS-${String(i + 1).padStart(2, "0")}`, name: names[i], node, x, y,
      elevation: 74 + i % 4 * 3, area: "Site-wide", status: "Active", type: types[i % types.length]
    };
  });
  return { nodes, roads, loadingPoints, destinations };
}

function shortestPath(source: number, target: number, roads: Road[], nodes: { elevation: number }[], requiredRoad?: string) {
  const active = roads.filter((road) => road.status === "Open");
  const findPath = (from: number, to: number) => {
    const dist = new Map<number, number>([[from, 0]]);
    const prev = new Map<number, { node: number; step: { road: Road; from: number; to: number } }>();
    const queue = new Set<number>([...nodes.keys()]);
    while (queue.size) {
      let current = -1;
      let best = Infinity;
      for (const n of queue) {
        if ((dist.get(n) ?? Infinity) < best) { best = dist.get(n)!; current = n; }
      }
      if (current === -1 || best === Infinity || current === to) break;
      queue.delete(current);
      for (const road of active) {
        const next = road.start === current ? road.end : road.end === current && road.direction === "Two-way" ? road.start : -1;
        if (next < 0 || !queue.has(next)) continue;
        const candidate = best + geometryLength(road.coordinates);
        if (candidate < (dist.get(next) ?? Infinity)) {
          dist.set(next, candidate);
          prev.set(next, { node: current, step: { road, from: current, to: next } });
        }
      }
    }
    if (!dist.has(to)) return null;
    const path: { road: Road; from: number; to: number }[] = [];
    let current = to;
    while (current !== from) {
      const link = prev.get(current);
      if (!link) return null;
      path.unshift(link.step);
      current = link.node;
    }
    return { steps: path, distance: dist.get(to)! };
  };
  let result: { steps: { road: Road; from: number; to: number }[]; distance: number } | null = null;
  if (!requiredRoad) result = findPath(source, target);
  else {
    const required = active.find((road) => road.id === requiredRoad);
    if (required) {
      const candidates: Array<{
        first: ReturnType<typeof findPath>;
        middle: { road: Road; from: number; to: number };
        last: ReturnType<typeof findPath>;
      }> = [
        { first: findPath(source, required.start), middle: { road: required, from: required.start, to: required.end }, last: findPath(required.end, target) },
        ...(required.direction === "Two-way" ? [{
          first: findPath(source, required.end), middle: { road: required, from: required.end, to: required.start }, last: findPath(required.start, target)
        }] : [])
      ];
      for (const { first, middle, last } of candidates) {
        if (!first || !last) continue;
        const candidate = { steps: [...first.steps, middle, ...last.steps], distance: first.distance + geometryLength(middle.road.coordinates) + last.distance };
        if (!result || candidate.distance < result.distance) result = candidate;
      }
    }
  }
  if (!result) return null;
  const geometry: [number, number][] = [];
  for (const step of result.steps) {
    const coords = step.from === step.road.start ? step.road.coordinates : [...step.road.coordinates].reverse();
    geometry.push(...coords.filter((_, index) => !geometry.length || index > 0));
  }
  const elevationFrom = nodes[source].elevation;
  const elevationTo = nodes[target].elevation;
  const distance3d = Math.sqrt(result.distance ** 2 + (elevationTo - elevationFrom) ** 2);
  return { roads: result.steps.map((step) => step.road), distance: result.distance, distance3d, geometry };
}

function loadInitial() {
  const demo = buildDemo();
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) {
      const data = JSON.parse(stored);
      return { ...demo, ...data };
    }
  } catch (error) {
    console.warn("Could not read local demo data:", error);
  }
  const sample = shortestPath(loadingPointNode(demo.loadingPoints, "LP-03"), loadingPointNode(demo.destinations, "DS-01"), demo.roads, demo.nodes);
  const initialRoutes: RouteRecord[] = sample ? [{
    id: "route-sample-1", loadingId: "LP-03", destinationId: "DS-01", roadId: "MHR-01",
    distance: sample.distance, distance3d: sample.distance3d, date: new Date().toISOString(),
    status: "Valid", roadIds: sample.roads.map((road) => road.id), geometry: sample.geometry
  }] : [];
  return { ...demo, routes: initialRoutes, speed: 30, shortLimit: 5, mediumLimit: 10 };
}

function loadingPointNode(points: Point[], id: string) { return points.find((point) => point.id === id)?.node ?? 0; }
function markerIcon(color: string) {
  return L.divIcon({
    className: "custom-marker",
    html: `<span style="--marker-color:${color}"></span>`,
    iconSize: [18, 18], iconAnchor: [9, 9]
  });
}
const loadingIcon = markerIcon(green);
const destinationIcon = markerIcon(red);

function MapController({ feature, route, onCoordinates, fullscreen, onFullscreen }: {
  feature?: [number, number] | null; route?: [number, number][]; onCoordinates: (coords: string) => void; fullscreen: boolean; onFullscreen: () => void;
}) {
  const map = useMap();
  useEffect(() => {
    if (feature) map.flyTo(feature, Math.max(map.getZoom(), 14), { duration: 0.7 });
  }, [feature, map]);
  useEffect(() => {
    if (route?.length) map.fitBounds(L.latLngBounds(route as LatLngExpression[]), { padding: [50, 50], maxZoom: 14 });
  }, [route, map]);
  useEffect(() => {
    if (!fullscreen) return;
    setTimeout(() => map.invalidateSize(), 100);
  }, [fullscreen, map]);
  useMapEvents({
    mousemove(e) { onCoordinates(`${e.latlng.lat.toFixed(5)}°, ${e.latlng.lng.toFixed(5)}°`); }
  });
  return (
    <div className="map-tools">
      <button title="Zoom in" onClick={() => map.zoomIn()}><ZoomIn size={16} /></button>
      <button title="Zoom out" onClick={() => map.zoomOut()}><ZoomOut size={16} /></button>
      <button title="Toggle full screen" onClick={onFullscreen}><LocateFixed size={16} /></button>
      <span className="map-coordinate"><Compass size={13} /> {fullscreen ? "Full screen map" : "UTM 51S · Live cursor coordinates"}</span>
    </div>
  );
}

function App() {
  const initial = useMemo(loadInitial, []);
  const [loadingPoints, setLoadingPoints] = useState<Point[]>(initial.loadingPoints);
  const [destinations, setDestinations] = useState<Point[]>(initial.destinations);
  const [roads, setRoads] = useState<Road[]>(initial.roads);
  const [nodes] = useState(initial.nodes);
  const [routes, setRoutes] = useState<RouteRecord[]>(initial.routes);
  const [pit, setPit] = useState(loadPit);
  const [isPit, setIsPit] = useState(true);
  const [pitRoutes, setPitRoutes] = useState<RouteRecord[]>([]);
  const [pitRoute, setPitRoute] = useState<[number, number][]>([]);
  const [strPreview, setStrPreview] = useState<StrPreview | null>(null);
  const importRequest = useRef(0);
  const [page, setPage] = useState<Page>("Dashboard");
  const [activeLoading, setActiveLoading] = useState("LP-03");
  const [activeDestination, setActiveDestination] = useState("DS-01");
  const [selectedRoad, setSelectedRoad] = useState("");
  const [method, setMethod] = useState<"2D" | "3D">("2D");
  const [speed, setSpeed] = useState(Number(initial.speed) || 30);
  const [result, setResult] = useState<RouteRecord | null>(null);
  const [notice, setNotice] = useState("");
  const [mapFeature, setMapFeature] = useState<[number, number] | null>(null);
  const [coordinates, setCoordinates] = useState("3.88000° S, 121.79000° E");
  const [fullscreen, setFullscreen] = useState(false);
  const [baseLayer, setBaseLayer] = useState("Street");
  const orthophoto = useOrthophoto();
  const [orthophotoOpen, setOrthophotoOpen] = useState(false);
  const [layers, setLayers] = useState({ loading: true, destinations: true, roads: true, boundary: true });
  const [search, setSearch] = useState("");
  const [tableSearch, setTableSearch] = useState("");
  const [filterLoading, setFilterLoading] = useState("");
  const [filterDestination, setFilterDestination] = useState("");
  const [sortAscending, setSortAscending] = useState(true);
  const [pageNumber, setPageNumber] = useState(1);
  const [modal, setModal] = useState<{ type: FeatureType; item?: Point | Road } | null>(null);
  const [mobileMenu, setMobileMenu] = useState(false);
  const [shortLimit, setShortLimit] = useState(Number(initial.shortLimit) || 5);
  const [mediumLimit, setMediumLimit] = useState(Number(initial.mediumLimit) || 10);
  const [role, setRole] = useState("GIS Engineer");
  const fileInput = useRef<HTMLInputElement>(null);
  const [importType, setImportType] = useState<FeatureType>("loadingPoints");
  const [importPreview, setImportPreview] = useState<{ type: FeatureType; records: Point[]; fileName: string } | null>(null);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ loadingPoints, destinations, roads, routes, speed, shortLimit, mediumLimit })); }
    catch (error) { console.error("Could not save local demo data:", error); }
  }, [loadingPoints, destinations, roads, routes, speed, shortLimit, mediumLimit]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 3800);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === "Escape") setFullscreen(false); };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const activeRoads = useMemo(() => roads.filter((road) => road.status === "Open"), [roads]);
  const activeLoads = useMemo(() => loadingPoints.filter((point) => point.status === "Active"), [loadingPoints]);
  const activeDests = useMemo(() => destinations.filter((point) => point.status === "Active"), [destinations]);
  const availableRoutePairs = useMemo(() => {
    let count = 0;
    for (const loading of activeLoads) {
      for (const destination of activeDests) {
        if (shortestPath(loading.node, destination.node, roads, nodes)) count += 1;
      }
    }
    return count;
  }, [activeLoads, activeDests, roads, nodes]);
  const currentPageTitle = page === "Loading Point" || page === "Destination" || page === "Main Hauling Road" ? `${page} Database` : page;

  const calculate = (loadingId = activeLoading, destinationId = activeDestination, roadId = selectedRoad) => {
    const loading = loadingPoints.find((point) => point.id === loadingId);
    const destination = destinations.find((point) => point.id === destinationId);
    if (!loading || !destination) {
      setNotice("Select an active loading point and destination.");
      return;
    }
    if (loading.status !== "Active" || destination.status !== "Active") {
      setNotice("Inactive points cannot be used for route calculation.");
      return;
    }
    const calculated = shortestPath(loading.node, destination.node, roads, nodes, roadId || undefined);
    if (!calculated) {
      setResult(null);
      setNotice(roadId && roads.find((road) => road.id === roadId)?.status !== "Open"
        ? "The selected road is closed or inactive and cannot be used."
        : "No connected route is available for this point combination.");
      return;
    }
    const pointElevationDistance = Math.abs(destination.elevation - loading.elevation);
    const next: RouteRecord = {
      id: `route-${Date.now()}`, loadingId, destinationId,
      roadId: roadId || calculated.roads.slice().sort((a, b) => a.id.localeCompare(b.id))[0]?.id || "—",
      requiredRoadId: roadId || undefined,
      distance: calculated.distance,
      distance3d: Math.sqrt(calculated.distance ** 2 + pointElevationDistance ** 2),
      date: new Date().toISOString(), status: "Valid", roadIds: calculated.roads.map((road) => road.id),
      geometry: calculated.geometry
    };
    setResult(next);
    setRoutes((existing) => [next, ...existing.filter((route) => route.loadingId !== loadingId || route.destinationId !== destinationId)].slice(0, 250));
    setMapFeature(null);
    setNotice(`Route calculated across ${calculated.roads.length} road segments.`);
  };

  useEffect(() => {
    setRoutes((existing) => existing.map((route) => {
      const loading = loadingPoints.find((point) => point.id === route.loadingId);
      const destination = destinations.find((point) => point.id === route.destinationId);
      if (!loading || !destination || loading.status !== "Active" || destination.status !== "Active") {
        return { ...route, status: "Disconnected", distance: 0, distance3d: 0, geometry: [], roadIds: [] };
      }
      const calculated = shortestPath(loading.node, destination.node, roads, nodes, route.requiredRoadId);
      if (!calculated) return { ...route, status: "Disconnected", distance: 0, distance3d: 0, geometry: [], roadIds: [] };
      return {
        ...route, status: "Valid", distance: calculated.distance,
        distance3d: Math.sqrt(calculated.distance ** 2 + (destination.elevation - loading.elevation) ** 2),
        roadId: route.requiredRoadId ?? calculated.roads.slice().sort((a, b) => a.id.localeCompare(b.id))[0]?.id ?? "—",
        roadIds: calculated.roads.map((road) => road.id), geometry: calculated.geometry, date: new Date().toISOString()
      };
    }));
  }, [roads, loadingPoints, destinations, nodes]);

  const showRoute = (route: RouteRecord) => {
    setResult(route);
    setPage("Map Viewer");
    setMapFeature(null);
  };

  const exportRows = async (rows: object[], name: string, excel = false) => {
    if (!rows.length) { setNotice("There is no data to export."); return; }
    try {
      const dateSuffix = new Date().toISOString().slice(0, 10);
      let blob: Blob;
      let extension: string;
      if (excel) {
        const { strToU8, zipSync } = await import("fflate");
        const headers = Object.keys(rows[0]);
        const escapeXml = (value: string) => value.replace(/[<>&'"]/g, (character) => ({
          "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", "\"": "&quot;"
        })[character]!);
        const columnName = (column: number) => {
          let name = "";
          for (let value = column + 1; value > 0; value = Math.floor((value - 1) / 26)) {
            name = String.fromCharCode(65 + (value - 1) % 26) + name;
          }
          return name;
        };
        const cellXml = (value: unknown, reference: string) => {
          if (typeof value === "number" && Number.isFinite(value)) return `<c r="${reference}"><v>${value}</v></c>`;
          if (typeof value === "boolean") return `<c r="${reference}" t="b"><v>${value ? 1 : 0}</v></c>`;
          const text = Array.isArray(value) ? value.join(", ") : String(value ?? "");
          return `<c r="${reference}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
        };
        const data = [headers, ...rows.map((row) => headers.map((header) => (row as Record<string, unknown>)[header]))];
        const sheetRows = data.map((values, rowIndex) =>
          `<row r="${rowIndex + 1}">${values.map((value, columnIndex) => cellXml(value, `${columnName(columnIndex)}${rowIndex + 1}`)).join("")}</row>`
        ).join("");
        const files = {
          "[Content_Types].xml": strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'),
          "_rels/.rels": strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
          "xl/workbook.xml": strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>'),
          "xl/_rels/workbook.xml.rels": strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
          "xl/worksheets/sheet1.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`)
        };
        blob = new Blob([zipSync(files)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
        extension = "xlsx";
      } else {
        const headers = Object.keys(rows[0]);
        const quote = (value: unknown) => {
          let text = String(value ?? "");
          if (/^[=+\-@]/.test(text)) text = `'${text}`;
          return `"${text.replace(/"/g, '""')}"`;
        };
        const content = [headers, ...rows.map((row) => headers.map((header) => (row as Record<string, unknown>)[header]))]
          .map((values) => values.map(quote).join(",")).join("\r\n");
        blob = new Blob(["\uFEFF", content], { type: "text/csv;charset=utf-8" });
        extension = "csv";
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${name}-${dateSuffix}.${extension}`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      console.error("Could not export data:", error);
      setNotice(error instanceof Error ? `Export failed: ${error.message}` : "Export failed.");
    }
  };

  const startImport = (type: FeatureType) => {
    setImportType(type);
    importRequest.current++;
    setImportPreview(null);
    setStrPreview(null);
    if (fileInput.current) {
      fileInput.current.multiple = type === "destinations";
      fileInput.current.click();
    }
  };
  const handleImport = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    const [file] = files;
    if (!file) return;
    const request = ++importRequest.current;
    try {
      if (files.some((item) => /\.str$/i.test(item.name))) {
        if (!files.every((item) => /\.str$/i.test(item.name))) throw new Error("Select only STR files in a STR batch.");
        const parsed = await Promise.all(files.map(async (item) => parseStr(await item.text(), item.name, importType)));
        if (request === importRequest.current) setStrPreview({ kind: importType,
          features: parsed.flatMap((item) => item.features), issues: parsed.flatMap((item) => item.issues), rejected: parsed.reduce((total, item) => total + item.rejected, 0) });
        return;
      }
      if (files.length !== 1) throw new Error("Select one CSV or GeoJSON file at a time.");
      let records: Record<string, unknown>[];
      if (file.name.toLowerCase().endsWith(".geojson") || file.name.toLowerCase().endsWith(".json")) {
        const content = JSON.parse(await file.text());
        const features = content.type === "FeatureCollection" ? content.features : [];
        records = features.map((feature: { properties?: Record<string, unknown>; geometry?: { coordinates?: unknown } }) => ({
          ...(feature.properties ?? {}), geometry: feature.geometry?.coordinates
        }));
      } else if (file.name.toLowerCase().endsWith(".csv")) {
        records = parseCsv(await file.text());
      } else {
        throw new Error("Demo import supports CSV and GeoJSON only. Configure the GIS import service for other formats.");
      }
      if (request !== importRequest.current) return;
      if (!records.length) throw new Error("No records found in the selected file.");
      if (importType === "roads") throw new Error("Road imports require validated LineString geometry and network node matching. Use the GIS backend for road imports.");
      const imported: Point[] = records.map((row, i) => {
        const id = String(row.id ?? row.ID ?? `${importType === "loadingPoints" ? "LP" : "DS"}-IMP-${Date.now()}-${i + 1}`);
        const name = String(row.name ?? row.Name ?? `${importType === "loadingPoints" ? "Loading Point" : "Destination"} ${i + 1}`);
        const easting = Number(row.easting ?? row.Easting ?? row.x);
        const northing = Number(row.northing ?? row.Northing ?? row.y);
        if (!Number.isFinite(easting) || !Number.isFinite(northing)) throw new Error(`Record ${i + 1} needs numeric easting and northing fields.`);
        const nearest = nodes.reduce((best: typeof nodes[number], node: typeof nodes[number]) => Math.hypot(node.x - easting, node.y - northing) < Math.hypot(best.x - easting, best.y - northing) ? node : best, nodes[0]);
        return {
          id, name, node: nearest.id, x: easting, y: northing, elevation: Number(row.elevation ?? row.Elevation ?? nearest.elevation),
          area: String(row.area ?? row.area_name ?? "Imported"), status: String(row.status ?? "Active").toLowerCase() === "inactive" ? "Inactive" as const : "Active" as const,
          ...(importType === "destinations" ? { type: String(row.type ?? row.destination_type ?? "Stockpile") } : {})
        };
      });
      const currentIds = new Set((importType === "loadingPoints" ? loadingPoints : destinations).map((point) => point.id));
      for (const point of imported) {
        if (currentIds.has(point.id)) throw new Error(`Record ID ${point.id} already exists. Resolve duplicate IDs before importing.`);
        currentIds.add(point.id);
      }
      setImportPreview({ type: importType, records: imported, fileName: file.name });
      setNotice(`${imported.length} records validated. Review the import preview before saving.`);
    } catch (error) {
      if (request === importRequest.current) setNotice(error instanceof Error ? error.message : "Could not import this file.");
    }
  };

  const confirmImport = () => {
    if (!importPreview) return;
    if (importPreview.type === "loadingPoints") setLoadingPoints((items) => [...items, ...importPreview.records]);
    else setDestinations((items) => [...items, ...importPreview.records]);
    setIsPit(false);
    setNotice(`Imported ${importPreview.records.length} demonstration records from ${importPreview.fileName}.`);
    setImportPreview(null);
  };

  const saveFeature = (type: FeatureType, formData: FormData, existing?: Point | Road) => {
    const value = (key: string, fallback = "") => String(formData.get(key) ?? fallback);
    if (type === "roads") {
      const old = existing as Road | undefined;
      const start = Number(value("start", String(old?.start ?? 0)));
      const end = Number(value("end", String(old?.end ?? 1)));
      const updated: Road = {
        id: value("id", old?.id ?? `MHR-${String(roads.length + 1).padStart(2, "0")}`),
        name: value("name", old?.name ?? "New road segment"),
        start, end,
        width: Number(value("width", String(old?.width ?? 18))), grade: Number(value("grade", String(old?.grade ?? 3))),
        speed: Number(value("speed", String(old?.speed ?? 30))),
        direction: value("direction", old?.direction ?? "Two-way") as Road["direction"],
        status: value("status", old?.status ?? "Open") as Road["status"],
        coordinates: old && old.start === start && old.end === end ? old.coordinates : segmentGeometry(start, end, nodes)
      };
      if (updated.start === updated.end || updated.start < 0 || updated.end > 18) { setNotice("Road endpoints must be two different network nodes (0–18)."); return; }
      if (!updated.id.trim() || !updated.name.trim() || (!old && roads.some((road) => road.id === updated.id))) {
        setNotice("Road ID and name are required, and IDs must be unique.");
        return;
      }
      setRoads((items) => old ? items.map((item) => item.id === old.id ? updated : item) : [...items, updated]);
    } else {
      const old = existing as Point | undefined;
      const typePrefix = type === "loadingPoints" ? "LP" : "DS";
      const id = value("id", old?.id ?? `${typePrefix}-${String(Date.now()).slice(-5)}`);
      const node = Number(value("node", String(old?.node ?? 0)));
      const point: Point = {
        id, name: value("name", old?.name ?? ""), node, x: nodes[node]?.x ?? 0, y: nodes[node]?.y ?? 0,
        elevation: Number(value("elevation", String(old?.elevation ?? 80))),
        area: value("area", old?.area ?? "Pit A"),
        status: value("status", old?.status ?? "Active") as Point["status"],
        ...(type === "destinations" ? { type: value("type", (old as Point | undefined)?.type ?? "Stockpile") } : {})
      };
      const currentItems = type === "loadingPoints" ? loadingPoints : destinations;
      if (!point.id.trim() || !point.name.trim() || !nodes[node] || (!old && currentItems.some((item) => item.id === point.id))) {
        setNotice("Enter a name, a valid network node (0–18), and a unique ID.");
        return;
      }
      if (type === "loadingPoints") setLoadingPoints((items) => old ? items.map((item) => item.id === old.id ? point : item) : [...items, point]);
      else setDestinations((items) => old ? items.map((item) => item.id === old.id ? point : item) : [...items, point]);
    }
    setModal(null);
    setNotice("Demonstration data saved in this browser.");
  };

  const deleteFeature = (type: FeatureType, id: string) => {
    if (!window.confirm(`Delete ${id} from this browser's demonstration data?`)) return;
    if (type === "loadingPoints") setLoadingPoints((items) => items.filter((item) => item.id !== id));
    else if (type === "destinations") setDestinations((items) => items.filter((item) => item.id !== id));
    else setRoads((items) => items.filter((item) => item.id !== id));
    setRoutes((items) => items.filter((item) => item.loadingId !== id && item.destinationId !== id && item.roadId !== id));
    setNotice("Demonstration record deleted.");
  };

  const calculateMatrix = () => {
    const calculated = activeLoads.flatMap((load) => activeDests.map((destination) => {
      const path = shortestPath(load.node, destination.node, roads, nodes);
      return { "Loading Point": load.id, Destination: destination.id, "Distance (km)": path ? Number((path.distance / 1000).toFixed(3)) : "No route" };
    }));
    exportRows(calculated, "hauling-distance-matrix", true);
    setNotice(`Calculated ${calculated.length} combinations and exported an Excel workbook.`);
  };

  const datasetRoutes = isPit ? pitRoutes : routes;
  const filteredRoutes = useMemo(() => datasetRoutes.filter((route) =>
    (!tableSearch || `${route.loadingId} ${route.destinationId} ${route.roadId}`.toLowerCase().includes(tableSearch.toLowerCase())) &&
    (!filterLoading || route.loadingId === filterLoading) && (!filterDestination || route.destinationId === filterDestination)
  ).sort((a, b) => sortAscending ? a.distance - b.distance : b.distance - a.distance), [datasetRoutes, tableSearch, filterLoading, filterDestination, sortAscending]);
  const pageSize = 6;
  const visibleRoutes = filteredRoutes.slice((pageNumber - 1) * pageSize, pageNumber * pageSize);

  const navigation: { name: Page; icon: typeof MapIcon; group?: string }[] = [
    { name: "Dashboard", icon: BarChart3 },
    { name: "Hauling Distance", icon: Navigation },
    { name: "Loading Point", icon: MapPinned, group: "DATABASE" },
    { name: "Destination", icon: LocateFixed },
    { name: "Main Hauling Road", icon: Waypoints },
    { name: "Distance Matrix", icon: Boxes },
    { name: "Map Viewer", icon: MapIcon, group: "WORKSPACE" },
    { name: "Reports", icon: ClipboardList },
    { name: "Settings", icon: Settings, group: "SYSTEM" }
  ];

  const datasetLabel = isPit ? "Dataset Utama" : "Data Contoh";
  const mapLayerItems: Array<[keyof typeof layers, string, number]> = [
    ["loading", "Loading points", isPit ? pit.loadingPoints.length : loadingPoints.length],
    ["destinations", "Destinations", isPit ? pit.destinations.length : destinations.length],
    ["roads", "Hauling roads", isPit ? pit.roads.length : roads.length],
  ];
  if (!isPit) mapLayerItems.push(["boundary", "Mining boundary", 1]);
  const renderMap = () => (
    <div className={`leaflet-shell ${fullscreen ? "leaflet-fullscreen" : ""}`}>
      <MapContainer center={CENTER} zoom={12} scrollWheelZoom className="leaflet-map">
        {baseLayer === "Street" && <TileLayer zIndex={1} attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />}
        {baseLayer === "Satellite" && <TileLayer zIndex={1} attribution="Tiles &copy; Esri" url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}" />}
        {baseLayer === "Topographic" && <TileLayer zIndex={1} attribution="Map data: OpenStreetMap contributors, SRTM | Map style: OpenTopoMap" url="https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png" />}
        <OrthophotoLayer layer={orthophoto} />
        <ScaleControl position="bottomleft" imperial={false} />
        {isPit ? <PitMapLayers dataset={pit} layers={layers} route={pitRoute} loadingIcon={loadingIcon} destinationIcon={destinationIcon} /> : <>
        {layers.boundary && <Polygon positions={[[...xyToLatLng(-1300, -900)], [...xyToLatLng(38400, -900)], [...xyToLatLng(38400, 1150)], [...xyToLatLng(-1300, 1150)]]} pathOptions={{ color: "#354966", weight: 1.5, fillColor: "#73859b", fillOpacity: 0.08, dashArray: "7 6" }}><Popup>Demonstration mining boundary</Popup></Polygon>}
        {layers.roads && roads.map((road) => <Polyline key={road.id} positions={road.coordinates} pathOptions={{ color: road.status === "Open" ? "#e9ab36" : "#8994a2", weight: 4, opacity: road.status === "Open" ? 0.82 : 0.65, dashArray: road.status !== "Open" ? "6 7" : undefined }} eventHandlers={{ click: () => setNotice(`${road.name} · ${geometryLength(road.coordinates).toFixed(0)} m · ${road.status}`) }}><Popup><strong>{road.name}</strong><br />{geometryLength(road.coordinates).toFixed(0)} m · {road.direction} · {road.status}</Popup></Polyline>)}
        {result?.geometry?.length && <Polyline positions={result.geometry} pathOptions={{ color: blue, weight: 7, opacity: 0.96, lineCap: "round", lineJoin: "round" }}><Popup>Selected route · {(result.distance / 1000).toFixed(2)} km</Popup></Polyline>}
        {layers.loading && loadingPoints.map((point) => <Marker key={point.id} position={xyToLatLng(point.x, point.y)} icon={loadingIcon} eventHandlers={{ click: () => setMapFeature(xyToLatLng(point.x, point.y)) }}><Popup><strong>{point.name}</strong><br />{point.id} · {point.area}<br />{point.status} · Demo data</Popup></Marker>)}
        {layers.destinations && destinations.map((point) => <Marker key={point.id} position={xyToLatLng(point.x, point.y)} icon={destinationIcon}><Popup><strong>{point.name}</strong><br />{point.id} · {point.type}<br />{point.status} · Demo data</Popup></Marker>)}
        </>}
        <MapController feature={mapFeature} route={isPit ? undefined : result?.geometry} onCoordinates={setCoordinates} fullscreen={fullscreen} onFullscreen={() => setFullscreen((value) => !value)} />
      </MapContainer>
      <div className="map-overlay-controls">
        <label><Layers2 size={14} /><select value={baseLayer} onChange={(e) => setBaseLayer(e.target.value)}><option>Street</option><option>Satellite</option><option>Topographic</option></select></label>
        <div className="layer-popover">
          <button className="map-control-button" onClick={(e) => e.currentTarget.nextElementSibling?.classList.toggle("show")}><Layers2 size={15} /> Layers <ChevronDown size={13} /></button>
          <div className="layer-menu">
            {mapLayerItems.map(([key, title]) => (
              <label key={key}><input type="checkbox" checked={layers[key as keyof typeof layers]} onChange={() => setLayers((value) => ({ ...value, [key]: !value[key as keyof typeof value] }))} />{title}</label>
            ))}
            <label><input type="checkbox" checked={orthophoto.visible} disabled={!orthophoto.source} onChange={orthophoto.toggle} /> Custom orthophoto</label>
          </div>
        </div>
      </div>
      <div className="map-footer-info"><span><i className="dot green" /> Loading point</span><span><i className="dot red" /> Destination</span><span><i className="line gold" /> Hauling road</span><span><i className="line route-blue" /> Selected route</span><span className="coords"><Compass size={12} /> {coordinates}</span></div>
    </div>
  );

  const renderCalculator = () => isPit ? <PitCalculator key={pit.loadingPoints.length + pit.destinations.length + pit.roads.length} dataset={pit} setRoute={setPitRoute}
    onCalculated={(from, to, calculated) => {
      const entry: RouteRecord = { id: `pit:${from.id}:${to.id}`, loadingId: from.id, destinationId: to.id,
        roadId: calculated.roadIds[0] ?? "", roadIds: calculated.roadIds, geometry: calculated.geometry,
        distance: calculated.distance, distance3d: calculated.distance, status: "Valid", date: new Date().toISOString() };
      setPitRoutes((items) => [entry, ...items.filter((item) => item.id !== entry.id)].slice(0, 250));
    }} /> : (
    <section className="panel calculator-panel">
      <div className="panel-heading"><div><p className="eyebrow">NETWORK ANALYSIS</p><h2>Distance calculator</h2></div><span className="live-tag"><i /> Live</span></div>
      <div className="form-field"><label htmlFor="loading-select">Loading point</label><select id="loading-select" value={activeLoading} onChange={(e) => setActiveLoading(e.target.value)}>{activeLoads.map((point) => <option key={point.id} value={point.id}>{point.id} · {point.area}</option>)}</select></div>
      <div className="form-field"><label htmlFor="destination-select">Destination</label><select id="destination-select" value={activeDestination} onChange={(e) => setActiveDestination(e.target.value)}>{activeDests.map((point) => <option key={point.id} value={point.id}>{point.id} · {point.name}</option>)}</select></div>
      <div className="form-field"><label htmlFor="road-select">Required road segment <span className="optional">Optional</span></label><select id="road-select" value={selectedRoad} onChange={(e) => setSelectedRoad(e.target.value)}><option value="">Shortest available network route</option>{roads.map((road) => <option key={road.id} value={road.id} disabled={road.status !== "Open"}>{road.id} · {road.status}</option>)}</select></div>
      <div className="calc-options">
        <div className="form-field"><label>Distance model</label><div className="segmented-control"><button className={method === "2D" ? "selected" : ""} onClick={() => setMethod("2D")}>2D Horizontal</button><button className={method === "3D" ? "selected" : ""} onClick={() => setMethod("3D")}>3D Elevation</button></div></div>
        <div className="form-field speed-field"><label htmlFor="speed">Average speed</label><div className="input-suffix"><input id="speed" type="number" min="1" max="100" value={speed} onChange={(e) => setSpeed(Math.max(1, Number(e.target.value)))} /><span>km/h</span></div></div>
      </div>
      <div className="calc-actions"><button className="button-primary" onClick={() => calculate()}><Navigation size={16} /> Calculate distance</button><button className="button-quiet" onClick={() => { setResult(null); setSelectedRoad(""); setNotice("Route selection cleared."); }}><X size={15} /> Reset</button></div>
      {result && result.status === "Valid" ? (
        <div className="result-card">
          <div className="result-head"><span className="result-icon"><Waypoints size={16} /></span><span className="result-label">CALCULATED ROUTE</span><span className="result-status"><Check size={12} /> Valid</span></div>
          <div className="result-distance">{((method === "3D" ? result.distance3d : result.distance) / 1000).toFixed(2)} <small>km</small></div>
          <div className="result-secondary">{(method === "3D" ? result.distance3d : result.distance).toLocaleString("en-US", { maximumFractionDigits: 0 })} meters <span>·</span> {((method === "3D" ? result.distance3d : result.distance) / (speed * 1000) * 60).toFixed(0)} min est.</div>
          <div className="result-endpoints"><div><i className="dot green" />{result.loadingId}</div><ArrowRight size={14} /><div><i className="dot red" />{result.destinationId}</div></div>
          <div className="result-meta">{result.roadIds.length} road segments <span>·</span> {new Date(result.date).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</div>
        </div>
      ) : (
        <div className="calculator-hint"><Waypoints size={18} /><p>Select a loading point and destination to calculate the connected road-network distance.</p><span>Dijkstra shortest path · 2D / 3D</span></div>
      )}
      <div className="projection-note"><ShieldCheck size={14} /> EPSG:32751 · Demo network geometry</div>
    </section>
  );

  const renderRoutesTable = (compact = false) => (
    <section className={`panel distance-table-panel ${compact ? "compact-table" : ""}`}>
      <div className="table-heading">
        <div><p className="eyebrow">ROUTE REGISTER</p><h2>Hauling distances <span className="count-pill">{routes.length}</span></h2></div>
        <div className="table-heading-actions">
          <div className="table-search"><Search size={14} /><input placeholder="Search routes..." value={tableSearch} onChange={(e) => { setTableSearch(e.target.value); setPageNumber(1); }} /></div>
          <button className="button-outline" onClick={() => exportRows(datasetRoutes.map((route, i) => ({ No: i + 1, LoadingPoint: route.loadingId, Destination: route.destinationId, MainHaulingRoad: route.roadId, Distance_m: route.distance.toFixed(0), Distance_km: (route.distance / 1000).toFixed(3), CalculationDate: route.date, Status: route.status })), "hauling-distances", true)}><Download size={14} /> Export</button>
        </div>
      </div>
      <div className="table-filters">
        <span><Filter size={13} /> Filters</span>
        <select value={filterLoading} onChange={(e) => { setFilterLoading(e.target.value); setPageNumber(1); }}><option value="">All loading points</option>{(isPit ? pit.loadingPoints : loadingPoints).map((point) => <option key={point.id} value={point.id}>{"label" in point ? point.label : point.id}</option>)}</select>
        <select value={filterDestination} onChange={(e) => { setFilterDestination(e.target.value); setPageNumber(1); }}><option value="">All destinations</option>{(isPit ? pit.destinations : destinations).map((point) => <option key={point.id} value={point.id}>{"label" in point ? point.label : point.id}</option>)}</select>
        <button className="text-button" onClick={() => { setFilterLoading(""); setFilterDestination(""); setTableSearch(""); }}>Clear all</button>
      </div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>No.</th><th>Loading point</th><th>Destination</th><th>Main hauling road</th><th><button className="sort-button" onClick={() => setSortAscending((value) => !value)}>Distance (m) <ArrowDownUp size={12} /></button></th><th>Distance (km)</th><th>Calculation date</th><th>Status</th><th>Action</th></tr></thead>
          <tbody>{visibleRoutes.length ? visibleRoutes.map((route, index) => (
            <tr key={route.id} className={result?.id === route.id ? "row-selected" : ""} onClick={() => { if (isPit) { setMapFeature(null); setPitRoute(route.geometry); setPage("Map Viewer"); } else showRoute(route); }}>
              <td className="muted-cell">{(pageNumber - 1) * pageSize + index + 1}</td>
              <td><span className="table-id"><i className="dot green" />{isPit ? pit.loadingPoints.find((point) => point.id === route.loadingId)?.label ?? route.loadingId : route.loadingId}</span></td><td><span className="table-id"><i className="dot red" />{isPit ? pit.destinations.find((point) => point.id === route.destinationId)?.label ?? route.destinationId : route.destinationId}</span></td>
              <td><span className="road-chip">{isPit ? pit.roads.find((road) => road.id === route.roadId)?.label ?? "—" : route.roadId}</span></td><td className="distance-strong">{route.status === "Valid" ? route.distance.toLocaleString("en-US", { maximumFractionDigits: 0 }) : "—"}</td><td>{route.status === "Valid" ? (route.distance / 1000).toFixed(3) : "—"}</td>
              <td className="date-cell">{new Date(route.date).toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" })}</td><td><span className={`status-tag ${route.status === "Valid" ? "status-active" : "status-inactive"}`}><i />{route.status}</span></td>
              <td onClick={(e) => e.stopPropagation()}><button className="icon-button" title="Recalculate route" disabled={isPit} onClick={() => calculate(route.loadingId, route.destinationId, route.requiredRoadId ?? "")}><Activity size={15} /></button><button className="icon-button" title="Show route on map" onClick={() => { if (isPit) { setMapFeature(null); setPitRoute(route.geometry); setPage("Map Viewer"); } else showRoute(route); }}><MapIcon size={15} /></button></td>
            </tr>
          )) : <tr><td colSpan={9} className="empty-table">No calculated routes match these filters. Use the distance calculator to add one.</td></tr>}</tbody>
        </table>
      </div>
      <div className="table-pagination"><span>Showing {filteredRoutes.length ? (pageNumber - 1) * pageSize + 1 : 0}–{Math.min(pageNumber * pageSize, filteredRoutes.length)} of {filteredRoutes.length} routes</span><div><button disabled={pageNumber <= 1} onClick={() => setPageNumber((n) => n - 1)}><ChevronLeft size={15} /></button><span className="pagination-current">{pageNumber}</span><button disabled={pageNumber * pageSize >= filteredRoutes.length} onClick={() => setPageNumber((n) => n + 1)}><ChevronRight size={15} /></button></div></div>
    </section>
  );

  const renderDashboard = () => {
    const stats = isPit ? [
      { label: "Loading points", value: String(pit.loadingPoints.length), total: "Dataset Utama", icon: MapPinned, color: "blue", trend: "" },
      { label: "Destinations", value: String(pit.destinations.length), total: "Dataset Utama", icon: LocateFixed, color: "green", trend: "" },
      { label: "Road segments", value: String(pit.roads.length), total: `${pit.roads.filter((road) => road.status === "open").length} open for routing`, icon: Waypoints, color: "amber", trend: "" },
      { label: "Calculated route pairs", value: String(pitRoutes.length), total: "This session", icon: Navigation, color: "purple", trend: "" },
    ] : [
      { label: "Active loading points", value: String(activeLoads.length).padStart(2, "0"), total: `${loadingPoints.length} total records`, icon: MapPinned, color: "blue", trend: "+3 this month" },
      { label: "Active destinations", value: String(activeDests.length).padStart(2, "0"), total: `${destinations.length} total records`, icon: LocateFixed, color: "green", trend: "All operational" },
      { label: "Road segments", value: String(roads.length).padStart(2, "0"), total: `${activeRoads.length} open for routing`, icon: Waypoints, color: "amber", trend: `${roads.length - activeRoads.length} restricted` },
      { label: "Available route pairs", value: String(availableRoutePairs), total: `of ${activeLoads.length * activeDests.length} potential pairs`, icon: Navigation, color: "purple", trend: availableRoutePairs === activeLoads.length * activeDests.length ? "Network connected" : "Some routes disconnected" }
    ];
    return <>
      <div className="stat-grid">{stats.map(({ label, value, total, icon: Icon, color, trend }) => <article className="stat-card" key={label}><div className="stat-top"><span className={`stat-icon ${color}`}><Icon size={18} /></span><span className="stat-more"><MoreHorizontal size={17} /></span></div><div className="stat-value">{value}</div><div className="stat-label">{label}</div><div className="stat-bottom"><span>{total}</span><span className={`trend ${color}`}>{trend}</span></div></article>)}</div>
      <div className="workbench-grid"><section className="panel map-panel"><div className="map-heading"><div><p className="eyebrow">SPATIAL OPERATIONS</p><h2>Mine site overview</h2></div><div className="map-heading-right"><span className="map-status"><i /> {isPit ? datasetLabel : "Network online"}</span><button className="button-outline" onClick={() => setPage("Map Viewer")}><MapIcon size={14} /> Open map</button></div></div>{renderMap()}</section>{renderCalculator()}</div>
      {renderRoutesTable(true)}
    </>;
  };

  const currentFeatureType = page === "Loading Point" ? "loadingPoints" : page === "Destination" ? "destinations" : "roads";
  const featureRows = currentFeatureType === "loadingPoints" ? loadingPoints : currentFeatureType === "destinations" ? destinations : roads;
  const filteredFeatures = featureRows.filter((item) => `${item.id} ${"name" in item ? item.name : ""} ${"area" in item ? item.area : ""} ${"status" in item ? item.status : ""}`.toLowerCase().includes(search.toLowerCase()));
  const renderDatabase = () => (
    <section className="panel full-table-panel">
      <div className="database-toolbar"><div><p className="eyebrow">DEMONSTRATION DATA</p><h2>{currentPageTitle}<span className="count-pill">{filteredFeatures.length}</span></h2><p className="section-description">Manage spatial records for the connected demo haul network. Changes are saved in this browser.</p></div><div className="database-actions"><button className="button-outline" onClick={() => startImport(currentFeatureType)}><Upload size={15} /> Import data</button><button className="button-outline" onClick={() => exportRows(featureRows as object[], `${page.toLowerCase().split(" ").join("-")}-data`, true)}><Download size={15} /> Export</button><button className="button-primary" onClick={() => setModal({ type: currentFeatureType })}><Plus size={16} /> Add {page === "Main Hauling Road" ? "segment" : "record"}</button></div></div>
      <div className="table-filters db-filters"><div className="table-search"><Search size={14} /><input placeholder={`Search ${page.toLowerCase()}...`} value={search} onChange={(e) => setSearch(e.target.value)} /></div><button className="button-outline" onClick={() => setNotice("Status and area filters are applied through the search field in this demo.")}><Filter size={14} /> Filter</button><span className="demo-badge"><ShieldCheck size={13} /> Synthetic demo dataset</span></div>
      <div className="table-wrap database-table"><table>
        {currentFeatureType === "roads" ? <><thead><tr><th>Road ID</th><th>Road name</th><th>Segment ID</th><th>Start → End node</th><th>Horizontal length</th><th>3D length</th><th>Width</th><th>Grade</th><th>Speed limit</th><th>Direction</th><th>Status</th><th>Actions</th></tr></thead><tbody>{(filteredFeatures as Road[]).map((road) => <tr key={road.id}><td className="distance-strong">{road.id}</td><td>{road.name}</td><td>{road.id}-01</td><td>N{road.start + 1} → N{road.end + 1}</td><td>{geometryLength(road.coordinates).toLocaleString("en-US", { maximumFractionDigits: 0 })} m</td><td>{Math.sqrt(geometryLength(road.coordinates) ** 2 + 4).toLocaleString("en-US", { maximumFractionDigits: 0 })} m</td><td>{road.width} m</td><td>{road.grade}%</td><td>{road.speed} km/h</td><td>{road.direction}</td><td><button className={`status-tag ${road.status === "Open" ? "status-active" : "status-inactive"}`} onClick={() => setRoads((items) => items.map((item) => item.id === road.id ? { ...item, status: item.status === "Open" ? "Closed" : "Open" } : item))}><i />{road.status}</button></td><td><button className="icon-button" onClick={() => setMapFeature(road.coordinates[0])}><MapIcon size={15} /></button><button className="icon-button" onClick={() => setModal({ type: "roads", item: road })}><Pencil size={14} /></button><button className="icon-button danger-icon" onClick={() => deleteFeature("roads", road.id)}><X size={15} /></button></td></tr>)}</tbody></> : <><thead><tr><th>{page} ID</th><th>{page} name</th><th>{currentFeatureType === "loadingPoints" ? "Pit / area" : "Type"}</th><th>Easting</th><th>Northing</th><th>Elevation</th><th>CRS</th><th>Status</th><th>Last updated</th><th>Actions</th></tr></thead><tbody>{(filteredFeatures as Point[]).map((point) => <tr key={point.id}><td className="distance-strong">{point.id}</td><td>{point.name}</td><td>{currentFeatureType === "loadingPoints" ? point.area : point.type}</td><td>{point.x.toLocaleString("en-US", { maximumFractionDigits: 1 })}</td><td>{point.y.toLocaleString("en-US", { maximumFractionDigits: 1 })}</td><td>{point.elevation.toFixed(1)} m</td><td><span className="road-chip">EPSG:32751</span></td><td><span className={`status-tag ${point.status === "Active" ? "status-active" : "status-inactive"}`}><i />{point.status}</span></td><td>{new Date().toLocaleDateString("en-US", { month: "short", day: "2-digit" })}</td><td><button className="icon-button" title="Show on map" onClick={() => { setMapFeature(xyToLatLng(point.x, point.y)); setPage("Map Viewer"); }}><MapIcon size={15} /></button><button className="icon-button" title="Edit" onClick={() => setModal({ type: currentFeatureType, item: point })}><Pencil size={14} /></button><button className="icon-button danger-icon" title="Delete" onClick={() => deleteFeature(currentFeatureType, point.id)}><X size={15} /></button></td></tr>)}</tbody></>}
      </table></div>
      <div className="table-pagination"><span>Showing {filteredFeatures.length} of {featureRows.length} records · Demo data</span><button className="text-button" onClick={() => setNotice("Geometry is snapped to the connected synthetic demonstration road network.")}>Network validation <ArrowRight size={14} /></button></div>
    </section>
  );

  const renderFullMap = () => <div className="map-page-layout"><section className="panel map-panel full-map-panel"><div className="map-heading"><div><p className="eyebrow">GIS WORKSPACE</p><h2>Interactive map viewer</h2></div><div className="map-heading-right"><span className="map-status"><i /> EPSG:32751</span><button className="button-outline" aria-expanded={orthophotoOpen} onClick={() => setOrthophotoOpen((value) => !value)}><Mountain size={14} /> Orthophoto</button></div></div>{orthophotoOpen && <OrthophotoControls layer={orthophoto} />}{renderMap()}</section><div className="map-side-column">{renderCalculator()}<section className="panel map-layer-card"><h3><Layers2 size={16} /> Map layers</h3><p>Toggle spatial features in the map.</p>{mapLayerItems.map(([key, label, count]) => <label className="layer-row" key={key}><span><input type="checkbox" checked={layers[key as keyof typeof layers]} onChange={() => setLayers((value) => ({ ...value, [key]: !value[key as keyof typeof value] }))} />{label}</span><small>{count}</small></label>)}</section></div></div>;

  const renderMatrix = () => <section className="panel matrix-panel"><div className="database-toolbar"><div><p className="eyebrow">NETWORK ANALYSIS</p><h2>Hauling distance matrix</h2><p className="section-description">Shortest available road-network distance for every active loading point and destination pair.</p></div><button className="button-primary" onClick={calculateMatrix}><FileSpreadsheet size={16} /> Calculate & export Excel</button></div><div className="matrix-legend"><span>Distance categories</span><i className="matrix-green" /> Short ≤ {shortLimit} km <i className="matrix-yellow" /> Medium ≤ {mediumLimit} km <i className="matrix-red" /> Long &gt; {mediumLimit} km</div><div className="matrix-scroll"><table className="matrix-table"><thead><tr><th>Loading point</th>{activeDests.map((point) => <th key={point.id}>{point.id}</th>)}</tr></thead><tbody>{activeLoads.map((load) => <tr key={load.id}><td>{load.id}</td>{activeDests.map((destination) => { const path = shortestPath(load.node, destination.node, roads, nodes); const km = path ? path.distance / 1000 : null; return <td key={destination.id} className={km === null ? "matrix-na" : km <= shortLimit ? "matrix-green" : km <= mediumLimit ? "matrix-yellow" : "matrix-red"}>{km === null ? "—" : km.toFixed(2)}</td>; })}</tr>)}</tbody></table></div><p className="matrix-footnote"><ShieldCheck size={14} /> Distances are derived from active segment geometries; closed / inactive roads are excluded. All rows are demonstration data.</p></section>;

  const renderReports = () => {
    const sampleDistances = routes.map((route) => route.distance / 1000);
    const average = sampleDistances.length ? sampleDistances.reduce((a, b) => a + b, 0) / sampleDistances.length : 0;
    const min = sampleDistances.length ? Math.min(...sampleDistances) : 0;
    const max = sampleDistances.length ? Math.max(...sampleDistances) : 0;
    const reportData = roads.slice(0, 8).map((road) => ({ name: road.id, distance: routes.filter((route) => route.roadIds.includes(road.id)).reduce((sum, route) => sum + route.distance / 1000, 0) || geometryLength(road.coordinates) / 1000 }));
    return <><div className="report-stats">{[{ title: "Average distance", value: `${average.toFixed(2)} km`, icon: Gauge }, { title: "Minimum distance", value: `${min.toFixed(2)} km`, icon: ArrowDown }, { title: "Maximum distance", value: `${max.toFixed(2)} km`, icon: ArrowDownUp }].map(({ title, value, icon: Icon }) => <div className="report-stat panel" key={title}><span className="stat-icon blue"><Icon size={17} /></span><span>{title}</span><strong>{value}</strong></div>)}</div><section className="panel report-panel"><div className="table-heading"><div><p className="eyebrow">ROAD NETWORK ANALYSIS</p><h2>Distance by main hauling road</h2></div><button className="button-outline" onClick={() => exportRows(reportData, "hauling-distance-report", true)}><Download size={14} /> Export report</button></div><div className="chart-area"><div className="chart-y-label">Route distance (km)</div><Suspense fallback={<div className="chart-loading">Preparing report chart…</div>}><DistanceChart data={reportData} /></Suspense></div><div className="report-note"><Activity size={15} /> Historical comparison becomes available as route recalculations are recorded. Current charts summarize locally saved demo calculations.</div></section>{renderRoutesTable()}</>;
  };

  const renderSettings = () => <div className="settings-grid"><section className="panel settings-card"><p className="eyebrow">PREFERENCES</p><h2>Distance categories</h2><p className="section-description">Set the color thresholds used in the distance matrix.</p><label className="settings-field">Short distance (km)<input type="number" min="0.1" value={shortLimit} onChange={(e) => setShortLimit(Math.max(0.1, Number(e.target.value)))} /></label><label className="settings-field">Medium distance upper limit (km)<input type="number" min={shortLimit} value={mediumLimit} onChange={(e) => setMediumLimit(Math.max(shortLimit, Number(e.target.value)))} /></label><div className="projection-note"><Check size={14} /> Settings save automatically in this browser</div></section><section className="panel settings-card"><p className="eyebrow">ACCESS PREVIEW</p><h2>Role selection</h2><p className="section-description">Display-only role preview. This is not authentication or a security boundary.</p><label className="settings-field">Current preview role<select value={role} onChange={(e) => setRole(e.target.value)}><option>Administrator</option><option>GIS Engineer</option><option>Viewer</option></select></label><div className="projection-note"><ShieldCheck size={14} /> Production login and permission enforcement require backend configuration.</div></section><section className="panel settings-card"><p className="eyebrow">SPATIAL CONFIGURATION</p><h2>Coordinate reference system</h2><p className="section-description">Demo map location: Sulawesi, Indonesia. Synthetic coordinates use local EPSG:32751-like meter offsets.</p><label className="settings-field">Active CRS<select defaultValue="EPSG:32751"><option>EPSG:32751</option><option>EPSG:4326</option><option>Custom EPSG code</option></select></label><button className="button-outline" onClick={() => setNotice("CRS reprojection requires the configured GeoPandas / PyProj GIS backend.")}><Compass size={15} /> Configure transformation</button></section><section className="panel settings-card"><p className="eyebrow">DATA MANAGEMENT</p><h2>Demonstration data</h2><p className="section-description">Reset the local browser dataset to the original connected network demo.</p><button className="button-outline danger-outline" onClick={() => { if (window.confirm("Reset all locally saved demo changes and routes?")) { localStorage.removeItem(STORAGE_KEY); window.location.reload(); } }}><X size={14} /> Reset demo data</button></section></div>;

  const renderHaulingPage = () => <>{renderCalculator()}{renderRoutesTable()}</>;
  const renderCurrentContent = () => {
    if (isPit && (page === "Loading Point" || page === "Destination" || page === "Main Hauling Road")) {
      return <PitDatabase key={currentFeatureType} kind={currentFeatureType} dataset={pit}
        onImport={() => startImport(currentFeatureType)} onExport={(rows) => exportRows(rows, `pit-${currentFeatureType}`, true)}
        onShow={(coords) => {
          const layer = currentFeatureType === "loadingPoints" ? "loading" : currentFeatureType;
          setLayers((value) => ({ ...value, [layer]: true }));
          setPitRoute([]);
          setMapFeature(coords);
          setPage("Map Viewer");
        }} />;
    }
    if (isPit && (page === "Distance Matrix" || page === "Reports")) {
      return <section className="panel"><button className="button-outline" onClick={() => setPage("Hauling Distance")}>View Dataset Utama hauling distances</button></section>;
    }
    if (page === "Dashboard") return renderDashboard();
    if (page === "Loading Point" || page === "Destination" || page === "Main Hauling Road") return renderDatabase();
    if (page === "Map Viewer") return renderFullMap();
    if (page === "Hauling Distance") return renderHaulingPage();
    if (page === "Distance Matrix") return renderMatrix();
    if (page === "Reports") return renderReports();
    return renderSettings();
  };

  return <div className={`app-shell ${mobileMenu ? "mobile-nav-open" : ""}`}>
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark"><Mountain size={20} /></div><div className="brand-copy"><strong>Mine<span>Haul</span></strong><small>OPERATIONS PLATFORM</small></div><button className="mobile-close" onClick={() => setMobileMenu(false)}><X size={18} /></button></div>
      <div className="site-switcher"><div className="site-avatar">K</div><div><strong>Kolaka Nickel Mine</strong><small>Southeast Sulawesi, ID</small></div><ChevronDown size={15} /></div>
      <div className="nav-section-label">MAIN MENU</div>
      <nav className="side-nav">{navigation.map((item) => <div key={item.name}>{item.group && <div className="nav-section-label nav-group">{item.group}</div>}<button className={`nav-item ${page === item.name ? "active" : ""} ${item.name === "Distance Matrix" ? "sub-nav-item" : ""}`} onClick={() => { setPage(item.name); setMobileMenu(false); }}><item.icon size={17} strokeWidth={1.8} /><span>{item.name}</span>{item.name === "Dashboard" && <i className="active-marker" />}{item.name === "Hauling Distance" && <span className="nav-count">{datasetRoutes.length}</span>}</button></div>)}</nav>
      <div className="sidebar-bottom"><div className="support-card"><div className="support-icon"><CircleHelp size={17} /></div><strong>Need assistance?</strong><span>Open the GIS operations guide</span><button onClick={() => setNotice("See README.md for setup, GIS integrations, and data import notes.")}>View documentation <ArrowRight size={13} /></button></div><div className="profile-row"><div className="profile-avatar">GA</div><div><strong>GIS Analyst</strong><small>{role} · {datasetLabel}</small></div><MoreHorizontal size={17} /></div></div>
    </aside>
    <main className="main-content">
      <header className="topbar"><button className="mobile-menu-button" onClick={() => setMobileMenu(true)}><Menu size={20} /></button><div className="breadcrumbs"><span>Operations</span><ChevronRight size={14} /><strong>{currentPageTitle}</strong></div><div className="topbar-actions"><div className="last-updated"><Clock3 size={14} /><span>Last updated</span><strong>{new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</strong></div><button className="top-icon-button" title="Notifications" onClick={() => setNotice("No new operational alerts.")}><Bell size={17} /><i /></button><div className="top-profile"><div className="profile-avatar">GA</div><span>GIS Analyst</span><ChevronDown size={14} /></div></div></header>
      <div className="content-scroll"><div className="page-title-row"><div><div className="page-kicker"><span>OPERATIONS /</span> {currentPageTitle.toUpperCase()}</div><h1>{page === "Dashboard" ? "Mining Hauling Distance Dashboard" : currentPageTitle}</h1><p>{page === "Dashboard" ? "Monitor your mine site network and manage hauling operations." : page === "Map Viewer" ? "Explore spatial layers and calculate routes across the haul road network." : `Manage ${currentPageTitle.toLowerCase()} for the mine site.`}</p></div><div className="page-actions"><div className="date-range"><CalendarDays size={15} /> Today <ChevronDown size={13} /></div><button className="button-outline" onClick={() => exportRows(datasetRoutes.map((r) => ({ LoadingPoint: r.loadingId, Destination: r.destinationId, Distance_m: r.distance, Distance_km: r.distance / 1000 })), "hauling-operations")}><Download size={14} /> Export</button></div></div>
        <div className="demo-ribbon"><span><i /> {datasetLabel}</span><p>{isPit ? "Pit Kawasan survey records are stored in this browser." : "Synthetic mine network stored in this browser."}</p><button onClick={() => setNotice("Production deployment needs PostgreSQL/PostGIS, pgRouting, authentication, and configured map data providers.")}><CircleHelp size={14} /> About dataset</button></div>
        <label className="pit-dataset">Dataset <select value={isPit ? "pit" : "demo"} onChange={(event) => { setIsPit(event.target.value === "pit"); setPitRoute([]); setMapFeature(null); setFilterLoading(""); setFilterDestination(""); setTableSearch(""); setPageNumber(1); }}><option value="pit">Dataset Utama</option><option value="demo">Data Contoh</option></select></label>
        {renderCurrentContent()}
        <footer className="app-footer"><span>MineHaul Operations Platform <span className="footer-dot">·</span> GIS coordinate system EPSG:32751</span><span><i className="dot green" /> All systems operational <span className="footer-dot">·</span> {datasetLabel}</span></footer>
      </div>
    </main>
    {mobileMenu && <button className="mobile-backdrop" onClick={() => setMobileMenu(false)} aria-label="Close navigation" />}
    <input ref={fileInput} type="file" accept=".csv,.geojson,.json,.str" hidden onChange={handleImport} />
    {notice && <div className="toast"><Check size={16} />{notice}<button onClick={() => setNotice("")}><X size={14} /></button></div>}
    {fullscreen && <div className="fullscreen-esc">Press Esc to exit map</div>}
    {modal && <FeatureModal type={modal.type} item={modal.item} onClose={() => setModal(null)} onSave={(form) => saveFeature(modal.type, form, modal.item)} />}
    {strPreview && <StrImportDialog preview={strPreview} dataset={pit} cancel={() => setStrPreview(null)} confirm={(dataset) => {
      savePit(dataset);
      setPit(dataset);
      setPitRoutes([]);
      setMapFeature(null);
      setPitRoute([]);
      setIsPit(true);
      setStrPreview(null);
    }} />}
    {importPreview && <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setImportPreview(null); }}><section className="feature-modal import-preview">
      <div className="modal-heading"><div><p className="eyebrow">IMPORT VALIDATION</p><h2>Review {importPreview.records.length} records</h2><p className="section-description">{importPreview.fileName} · {importPreview.type === "loadingPoints" ? "Loading points" : "Destinations"}</p></div><button className="icon-button" onClick={() => setImportPreview(null)}><X size={18} /></button></div>
      <div className="import-summary"><Check size={15} /> Required fields and unique IDs passed validation. Records will be added to browser demo storage.</div>
      <div className="import-preview-table"><table><thead><tr><th>ID</th><th>Name</th><th>{importPreview.type === "loadingPoints" ? "Pit / area" : "Type"}</th><th>Easting</th><th>Northing</th></tr></thead><tbody>{importPreview.records.slice(0, 5).map((point) => <tr key={point.id}><td>{point.id}</td><td>{point.name}</td><td>{point.area}</td><td>{point.x}</td><td>{point.y}</td></tr>)}</tbody></table></div>
      {importPreview.records.length > 5 && <p className="section-description">Showing first 5 rows of {importPreview.records.length} validated records.</p>}
      <div className="modal-actions"><button className="button-outline" onClick={() => setImportPreview(null)}>Cancel import</button><button className="button-primary" onClick={confirmImport}><Check size={15} /> Confirm import</button></div>
    </section></div>}
  </div>;
}

function FeatureModal({ type, item, onClose, onSave }: { type: FeatureType; item?: Point | Road; onClose: () => void; onSave: (form: FormData) => void }) {
  const road = type === "roads" ? item as Road | undefined : undefined;
  const point = type !== "roads" ? item as Point | undefined : undefined;
  const title = type === "loadingPoints" ? "Loading point" : type === "destinations" ? "Destination" : "Road segment";
  return <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}><form className="feature-modal" onSubmit={(e) => { e.preventDefault(); onSave(new FormData(e.currentTarget)); }}><div className="modal-heading"><div><p className="eyebrow">{item ? "EDIT RECORD" : "NEW RECORD"}</p><h2>{item ? `Edit ${title.toLowerCase()}` : `Add ${title.toLowerCase()}`}</h2></div><button type="button" className="icon-button" onClick={onClose}><X size={18} /></button></div>
    <div className="modal-form-grid">
      <label>{type === "roads" ? "Road ID" : `${title} ID`}<input name="id" defaultValue={road?.id ?? point?.id} placeholder="Auto generated" /></label>
      <label>{type === "roads" ? "Road name" : `${title} name`}<input name="name" required defaultValue={road?.name ?? point?.name} placeholder={`${title} name`} /></label>
      {type === "roads" ? <>
        <label>Start node<select name="start" defaultValue={road?.start ?? 0}>{Array.from({ length: 19 }, (_, i) => <option key={i} value={i}>Node {i + 1}</option>)}</select></label>
        <label>End node<select name="end" defaultValue={road?.end ?? 1}>{Array.from({ length: 19 }, (_, i) => <option key={i} value={i}>Node {i + 1}</option>)}</select></label>
        <label>Road width (m)<input name="width" type="number" min="1" defaultValue={road?.width ?? 18} /></label><label>Grade (%)<input name="grade" type="number" min="0" step="0.1" defaultValue={road?.grade ?? 3} /></label>
        <label>Speed limit (km/h)<input name="speed" type="number" min="1" defaultValue={road?.speed ?? 30} /></label><label>Direction<select name="direction" defaultValue={road?.direction ?? "Two-way"}><option>Two-way</option><option>One-way</option></select></label>
        <label>Status<select name="status" defaultValue={road?.status ?? "Open"}><option>Open</option><option>Closed</option><option>Inactive</option></select></label>
      </> : <>
        {type === "loadingPoints" && <label>Pit / mining area<input name="area" defaultValue={point?.area ?? "Pit A"} /></label>}
        {type === "destinations" && <label>Destination type<select name="type" defaultValue={point?.type ?? "Stockpile"}>{["Stockpile", "ROM", "Waste Dump", "Ore Processing Plant", "Jetty", "Disposal Area"].map((kind) => <option key={kind}>{kind}</option>)}</select></label>}
        <label>Network node<select name="node" defaultValue={point?.node ?? 0}>{Array.from({ length: 19 }, (_, i) => <option key={i} value={i}>Node {i + 1}</option>)}</select></label>
        <label>Elevation (m)<input name="elevation" type="number" step="0.1" defaultValue={point?.elevation ?? 80} /></label>
        <label>Status<select name="status" defaultValue={point?.status ?? "Active"}><option>Active</option><option>Inactive</option></select></label>
      </>}
    </div><div className="modal-info"><ShieldCheck size={14} /> Coordinates snap to the synthetic EPSG:32751 demo network node.</div><div className="modal-actions"><button type="button" className="button-outline" onClick={onClose}>Cancel</button><button className="button-primary"><Check size={15} /> Save demonstration record</button></div>
  </form></div>;
}

export default App;
