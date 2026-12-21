"use client";
import { useEffect, useState } from "react";
import { nearbyAddress } from "./location-lookup";
import type { SelectedLocation } from "./selected-location";
import { nearbyTitle, unnamedStation } from "./position-tools";

// Only the confirmed, active location is eligible. This label must not enter
// persisted places, forecast payloads, favourites or the map provider's records.
export function useNearbyTitle(point: SelectedLocation | null) {
  const eligible = point && unnamedStation(point);
  const latitude = eligible ? point.latitudeWgs84 : undefined,
    longitude = eligible ? point.longitudeWgs84 : undefined;
  const [current, set] = useState<{
    latitude: number;
    longitude: number;
    title?: string;
    provider?: string;
  }>();
  useEffect(() => {
    if (latitude == null || longitude == null) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void nearbyAddress({ latitude, longitude }, controller.signal)
        .then((info) => {
          if (!controller.signal.aborted && info.available)
            set({
              latitude,
              longitude,
              title: nearbyTitle(info.address || info.name),
              provider: info.provider,
            });
        })
        .catch(() => {
          /* A coordinate label remains usable without a reverse service. */
        });
    }, 350);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [latitude, longitude]);
  return current && current.latitude === latitude && current.longitude === longitude
    ? current
    : undefined;
}
