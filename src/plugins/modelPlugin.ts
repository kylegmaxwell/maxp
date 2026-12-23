import type { Object3D } from 'three';
import type { STLResult } from '../utils/stl';

export type ParamValue = number | boolean;
export type ModelParams = Record<string, ParamValue>;

export type ParamControlDef<K extends string = string> =
  | {
      key: K;
      label?: string;
      type: 'number';
      default: number;
      min: number;
      max: number;
      step?: number;
    }
  | {
      key: K;
      label?: string;
      type: 'boolean';
      default: boolean;
    };

export interface ModelPlugin<P extends ModelParams = ModelParams> {
  id: string;
  label: string;
  params: readonly ParamControlDef<Extract<keyof P, string>>[];
  /** Optional 2D preview drawn on the left canvas. */
  drawPreview2D?: (
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    params: P,
  ) => void;
  /** Build Three.js objects for the 3D scene. */
  buildObjects: (params: P, wireframe: boolean) => Object3D[];
  /** Optional STL export builder. */
  buildSTLGeometry?: (params: P) => STLResult | null;
  /** Optional cache key for the 3D scene; defaults to serialized params. */
  contentKey?: (params: P) => string;
}

/** Helper to author a strongly-typed model plugin. */
export function defineModelPlugin<P extends ModelParams>(
  plugin: ModelPlugin<P>,
): ModelPlugin<P> {
  return plugin;
}

/** Build the initial parameter dictionary from a plugin's control definitions. */
export function createDefaultPluginParams(plugin: ModelPlugin<ModelParams>): ModelParams {
  const result: ModelParams = {};
  for (const def of plugin.params) {
    result[def.key] = def.default;
  }
  return result;
}
