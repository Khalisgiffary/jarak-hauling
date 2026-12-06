/// <reference types="vite/client" />
import { useEffect, useState, type FormEvent } from "react";
import { TileLayer, useMap } from "react-leaflet";

type Bounds = [[number, number], [number, number]];
type Source = { name: string; url: string; bounds: Bounds; minZoom: number; maxZoom: number; attribution: string };
const apiUrl = (import.meta.env.VITE_ORTHOPHOTO_API_URL as string | undefined)?.replace(/\/+$/, "");

function readSource(value: unknown): Source {
  if (!value || typeof value !== "object") throw new Error("Invalid orthophoto metadata.");
  const source = value as Source;
  if (!Array.isArray(source.bounds) || source.bounds.length !== 2 ||
      !source.bounds.every((point) => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite))) {
    throw new Error("Orthophoto bounds must contain southwest and northeast coordinates.");
  }
  const [[south, west], [north, east]] = source.bounds;
  if (south < -85.051129 || north > 85.051129 || west < -180 || east > 180 || south >= north || west >= east ||
      !Number.isInteger(source.minZoom) || !Number.isInteger(source.maxZoom) ||
      source.minZoom < 0 || source.maxZoom > 24 || source.minZoom > source.maxZoom ||
      typeof source.name !== "string" || typeof source.attribution !== "string" ||
      typeof source.url !== "string" || !["{z}", "{x}", "{y}"].every((part) => source.url.includes(part))) {
    throw new Error("Invalid orthophoto extent, zoom, or XYZ URL template.");
  }
  const url = new URL(source.url);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) {
    throw new Error("Orthophoto tiles require HTTPS outside localhost.");
  }
  return source;
}

function configuredSource() {
  const config = import.meta.env.VITE_ORTHOPHOTO_XYZ as string | undefined;
  if (!config) return { source: null, status: "Configure an XYZ source or connect the upload API." };
  try {
    return { source: readSource(JSON.parse(config)), status: "" };
  } catch (error) {
    return { source: null, status: error instanceof Error ? error.message : "Invalid XYZ configuration." };
  }
}

export function useOrthophoto() {
  const [initial] = useState(configuredSource);
  const [source, setSource] = useState(initial.source);
  const [visible, setVisible] = useState(false);
  const [ready, setReady] = useState(false);
  const [opacity, setOpacity] = useState(0.8);
  const [focus, setFocus] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [status, setStatus] = useState(initial.status);

  function toggle() {
    if (!source) return;
    if (visible) {
      setVisible(false);
      setReady(false);
      return;
    }
    setStatus("Loading orthophoto tiles…");
    setVisible(true);
    setFocus((value) => value + 1);
  }

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!apiUrl || uploading) return;
    const data = new FormData(event.currentTarget);
    const file = data.get("orthophoto");
    if (!(file instanceof File) || !file.size) return;
    setUploading(true);
    setStatus("Uploading and processing orthophoto…");
    try {
      const query = new URLSearchParams({ name: file.name, page: String(data.get("page") || 1) });
      const response = await fetch(`${apiUrl}/api/orthophotos?${query}`, { method: "POST", body: file });
      const payload = await response.json();
      if (!response.ok) throw new Error(typeof payload.detail === "string" ? payload.detail : `Upload failed (HTTP ${response.status}).`);
      const next = readSource({ ...payload, url: `${apiUrl}${payload.url}` });
      setSource(next);
      setReady(false);
      setVisible(true);
      setFocus((value) => value + 1);
      setStatus("Loading orthophoto tiles…");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Orthophoto upload failed.");
    } finally {
      setUploading(false);
    }
  }

  return { source, visible, ready, opacity, setOpacity, focus, zoom: () => setFocus((value) => value + 1),
    toggle, uploading, status, upload, setReady, setStatus, canUpload: Boolean(apiUrl) };
}

type Orthophoto = ReturnType<typeof useOrthophoto>;

export function OrthophotoLayer({ layer }: { layer: Orthophoto }) {
  const map = useMap();
  const { source, focus } = layer;
  useEffect(() => {
    if (source && focus) map.fitBounds(source.bounds, { padding: [24, 24], maxZoom: source.maxZoom });
  }, [map, source, focus]);
  if (!source || !layer.visible) return null;
  const attribution = source.attribution.replace(/[&<>]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[character] ?? character);
  return <TileLayer key={source.url} url={source.url} bounds={source.bounds} noWrap
    minNativeZoom={source.minZoom} maxNativeZoom={source.maxZoom} zIndex={2}
    opacity={layer.ready ? layer.opacity : 0} attribution={attribution}
    eventHandlers={{
      tileload: () => {
        if (!layer.ready) {
          layer.setReady(true);
          layer.setStatus("");
        }
      },
      tileerror: () => {
        if (!layer.ready) layer.setStatus("Could not load an orthophoto tile. Check the URL and coverage.");
      },
    }} />;
}

export function OrthophotoControls({ layer }: { layer: Orthophoto }) {
  const [file, setFile] = useState<File>();
  return <div className="orthophoto-controls">
    {layer.source && <>
      <p>{layer.source.name}</p>
      <label>Opacity {Math.round(layer.opacity * 100)}%
        <input type="range" min={0} max={1} step={0.05} value={layer.opacity}
          onChange={(event) => layer.setOpacity(Number(event.target.value))} />
      </label>
      <button className="button-outline" type="button" onClick={layer.zoom}>Zoom to orthophoto</button>
    </>}
    {layer.canUpload && <form onSubmit={layer.upload}>
      <label>Add orthophoto
        <input name="orthophoto" type="file" accept=".pdf,.ecw,.tif,.tiff" required
          onChange={(event) => setFile(event.currentTarget.files?.[0])} />
      </label>
      {file?.name.toLowerCase().endsWith(".pdf") && <label>PDF page
        <input name="page" type="number" step={1} min={1} defaultValue={1} required />
      </label>}
      <button className="button-outline" disabled={layer.uploading || !file}>
        {layer.uploading ? "Processing…" : "Upload orthophoto"}
      </button>
    </form>}
    <p role="status">{layer.status}</p>
  </div>;
}
