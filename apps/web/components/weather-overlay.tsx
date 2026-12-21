"use client";
import { useEffect, useRef, useState } from "react";
import type { MapField, MapSample } from "@photo-weather/shared";
import type { MapEngine } from "./map-engines";
import { publicApiFetch } from "./api-client";
import { sampleAt, layers, type Layer } from "./map-geometry";
import type { SelectedLocation } from "./selected-location";

export function useRegionalWeather(point: SelectedLocation | null) {
  const lat = point?.latitudeWgs84,
    lon = point?.longitudeWgs84;
  const [attempt, retry] = useState(0);
  const key = [lat, lon, attempt].join("/");
  const [data, set] = useState<{ key: string; value: MapField | null }>();
  useEffect(() => {
    if (lat == null || lon == null) return;
    const controller = new AbortController();
    const load = () =>
      publicApiFetch<MapField>("/maps/weather-field", {
        method: "POST",
        body: JSON.stringify({ latitude: lat, longitude: lon }),
        signal: controller.signal,
      })
        .then((value) => {
          if (!controller.signal.aborted) set({ key, value });
        })
        .catch(() => {
          if (!controller.signal.aborted) set({ key, value: null });
        });
    void load();
    const id = setInterval(() => {
      if (!document.hidden) void load();
    }, 900000);
    return () => {
      controller.abort();
      clearInterval(id);
    };
  }, [lat, lon, key]);
  return { data: data?.key === key ? data.value : undefined, retry: () => retry((a) => a + 1) };
}

function raster(samples: MapSample[], layer: Layer) {
  const tile = document.createElement("canvas");
  const size = 96;
  tile.width = tile.height = size;
  const ctx = tile.getContext("2d")!;
  const { min, max, colors } = layers[layer];
  const ramp = ctx.createLinearGradient(0, 0, size, 0);
  colors.forEach((c, i) => ramp.addColorStop(i / (colors.length - 1), c));
  ctx.fillStyle = ramp;
  ctx.fillRect(0, 0, size, 1);
  const palette = ctx.getImageData(0, 0, size, 1).data;
  const pixels = ctx.createImageData(size, size);
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const p = sampleAt(samples, (2 * (i + 0.5)) / size, (2 * (j + 0.5)) / size, layer);
      if (!p) continue;
      const n = Math.round((size - 1) * Math.max(0, Math.min(1, (p.value - min) / (max - min))));
      pixels.data.set(palette.subarray(n * 4, n * 4 + 4), (j * size + i) * 4);
    }
  ctx.putImageData(pixels, 0, 0);
  return tile;
}

export function WeatherOverlay({
  map,
  field,
  samples,
  layer,
}: {
  map: MapEngine;
  field: MapField;
  samples: MapSample[];
  layer: Layer;
}) {
  const canvas = useRef<HTMLCanvasElement>(null),
    base = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current!,
      backing = base.current!,
      ctx = el.getContext("2d"),
      heat = backing.getContext("2d");
    if (!ctx || !heat) return;
    const tile = raster(samples, layer);
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    const [south, west, north, east] = field.bounds;
    let width = 0,
      height = 0,
      frame = 0,
      visible = true,
      last = 0;
    let arrows: { x: number; y: number; angle: number; speed: number }[] = [];
    const paint = (ms: number) => {
      if (!visible || document.hidden) return;
      const animate = layer === "speed" && !reduce.matches && arrows.length > 0;
      if (animate) frame = requestAnimationFrame(paint);
      if (ms && ms - last < 48) return;
      last = ms;
      ctx.clearRect(0, 0, width, height);
      ctx.strokeStyle = "rgba(17,42,54,.7)";
      ctx.fillStyle = "white";
      ctx.lineWidth = 2;
      for (const a of arrows) {
        const offset = animate ? ((ms * Math.min(a.speed, 20) * 0.002 + a.y + a.x) % 16) - 8 : 0;
        ctx.save();
        ctx.translate(a.x, a.y);
        ctx.rotate(a.angle);
        ctx.translate(offset, 0);
        const len = 4 + Math.min(7, a.speed * 0.6);
        ctx.beginPath();
        ctx.moveTo(len, 0);
        ctx.lineTo(len - 6, -3.5);
        ctx.lineTo(len - 5, -1);
        ctx.lineTo(-len, -1);
        ctx.lineTo(-len, 1);
        ctx.lineTo(len - 5, 1);
        ctx.lineTo(len - 6, 3.5);
        ctx.closePath();
        ctx.stroke();
        ctx.fill();
        ctx.restore();
      }
    };
    function update() {
      cancelAnimationFrame(frame);
      if (!visible || document.hidden || !ctx || !heat) return;
      const a = map.project(north, west),
        b = map.project(south, east);
      width = el.clientWidth;
      height = el.clientHeight;
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      for (const surface of [el, backing]) {
        if (surface.width !== Math.floor(width * ratio)) surface.width = width * ratio;
        if (surface.height !== Math.floor(height * ratio)) surface.height = height * ratio;
      }
      for (const brush of [ctx, heat]) {
        brush.setTransform(ratio, 0, 0, ratio, 0, 0);
        brush.clearRect(0, 0, width, height);
      }
      const w = b.x - a.x,
        h = b.y - a.y;
      if (!(w > 0 && h > 0)) return;
      heat.globalAlpha = 0.62;
      heat.drawImage(tile, a.x, a.y, w, h);
      // Keep provider attribution and interactive station names unobscured.
      const origin = el.getBoundingClientRect();
      const labels = Array.from(
        el
          .closest(".pw-map-viewport")!
          .querySelectorAll(".pw-geo-pin,.leaflet-control-attribution,.amap-logo,.amap-copyright"),
        (node) => {
          const r = node.getBoundingClientRect(),
            x = r.left - origin.left,
            y = r.top - origin.top;
          const tail = node.classList.contains("named") ? 12 : 0;
          heat.save();
          heat.beginPath();
          heat.roundRect(x, y, r.width, r.height, tail ? 12 : 0);
          if (tail) {
            heat.moveTo(x + r.width / 2 + 6, y + r.height + 5);
            heat.arc(x + r.width / 2, y + r.height + 5, 6, 0, Math.PI * 2);
          }
          heat.clip();
          heat.clearRect(x - 1, y - 1, r.width + 2, r.height + tail + 2);
          heat.restore();
          return { x, y, w: r.width, h: r.height + tail };
        },
      );
      arrows = [];
      for (let y = 18; y < height; y += 38)
        for (let x = 20; x < width; x += 42) {
          if (
            labels.some(
              (r) => x > r.x - 14 && y > r.y - 14 && x < r.x + r.w + 14 && y < r.y + r.h + 14,
            )
          )
            continue;
          const wind = sampleAt(samples, (2 * (x - a.x)) / w, (2 * (y - a.y)) / h, layer)?.wind;
          if (!wind) continue;
          const speed = Math.hypot(wind.x, wind.y);
          if (speed > 0.25) arrows.push({ x, y, angle: Math.atan2(wind.y, wind.x), speed });
        }
      paint(0);
    }
    let pending = 0;
    const stop = map.watchViewport(() => {
      if (!pending)
        pending = requestAnimationFrame(() => {
          pending = 0;
          update();
        });
    });
    const observer = new IntersectionObserver((entries) => {
      visible = !!entries[0]?.isIntersecting;
      update();
    });
    observer.observe(el);
    document.addEventListener("visibilitychange", update);
    reduce.addEventListener("change", update);
    update();
    return () => {
      observer.disconnect();
      stop();
      cancelAnimationFrame(pending);
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", update);
      reduce.removeEventListener("change", update);
    };
  }, [field, samples, map, layer]);
  return (
    <div aria-hidden="true" className="atlas-weather">
      <canvas ref={base} />
      <canvas ref={canvas} />
    </div>
  );
}
