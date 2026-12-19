// 高德 JS API 里本项目用到的部分。官方的包不带类型，这里按用到的手写一份。

export type AMapEventHandler = (event: unknown) => void;

export interface AMapPoint {
  getLng(): number;
  getLat(): number;
}

export interface AMapMap {
  add(overlays: unknown | unknown[]): unknown;
  remove(overlays: unknown | unknown[]): void;
  clearMap(): void;
  setZoomAndCenter(zoom: number, center: [number, number], immediately?: boolean, duration?: number): void;
  setZoom(zoom: number, immediately?: boolean): void;
  setCenter(center: [number, number], immediately?: boolean): void;
  setMapStyle(style: string): void;
  getZoom(): number;
  getCenter(): AMapPoint;
  setFitView(overlays?: unknown[], immediately?: boolean, avoid?: [number, number, number, number], maxZoom?: number): void;
  getSize(): { width: number; height: number };
  addControl(control: unknown): void;
  on(event: string, handler: AMapEventHandler): void;
  off(event: string, handler: AMapEventHandler): void;
  resize(): void;
  destroy(): void;
}

export interface AMapOverlay {
  on(event: string, handler: AMapEventHandler): void;
}

export interface AMapMarker extends AMapOverlay {
  setPosition(position: [number, number]): void;
  getPosition(): AMapPoint;
  show(): void;
  hide(): void;
}

export interface AMapGeolocationResult {
  coords: AMapPoint;
  message?: string;
}

export interface AMapGeolocation {
  /** 高德这个回调在不同版本里是 (position) 或 (status, result) 两种形态，参数按 unknown 处理。 */
  getCurrentPosition(callback?: (statusOrPosition: unknown, result?: unknown) => void): unknown;
}

export interface AMapNamespace {
  Map: new (container: HTMLElement, options: Record<string, unknown>) => AMapMap;
  Marker: new (options: Record<string, unknown>) => AMapMarker;
  Polyline: new (options: Record<string, unknown>) => AMapOverlay;
  Scale: new (options?: Record<string, unknown>) => unknown;
  Geolocation: new (options?: Record<string, unknown>) => AMapGeolocation;
}
