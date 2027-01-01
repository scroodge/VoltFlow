export type MapPan = { x: number; y: number };
export const MAX_MAP_ZOOM = 19;
export const MIN_MAP_ZOOM = 2;

export function stepRouteMapZoom(baseZoom: number, zoomOffset: number, pan: MapPan, delta: number) {
  const minOffset = MIN_MAP_ZOOM - baseZoom;
  const maxOffset = MAX_MAP_ZOOM - baseZoom;
  const nextOffset = Math.max(minOffset, Math.min(maxOffset, zoomOffset + delta));
  if (nextOffset === zoomOffset) {
    return { zoomOffset, pan };
  }

  const scale = 2 ** (nextOffset - zoomOffset);
  return {
    zoomOffset: nextOffset,
    pan: { x: pan.x * scale, y: pan.y * scale },
  };
}
