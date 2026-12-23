import { clip3dBuilder, drawClipPreview2D, type ClipParams } from '../builders/clip3dBuilder';
import { defineModelPlugin, type ModelParams } from './modelPlugin';

export const clipPlugin = defineModelPlugin<ClipParams & ModelParams>({
  id: 'clip',
  label: 'Clip',
  params: [
    { key: 'extrudeDepth', label: 'extrudeDepth (mm)', type: 'number', default: 25.0, min: 4, max: 40, step: 0.5 },
    { key: 'boxWidth', label: 'boxWidth (mm)', type: 'number', default: 23.5, min: 10, max: 35, step: 0.5 },
    { key: 'slotWidth', label: 'slotWidth (mm)', type: 'number', default: 1.7, min: 1.0, max: 4.0, step: 0.1 },
    { key: 'crossWidth', label: 'crossWidth (mm)', type: 'number', default: 8.0, min: 1.0, max: 14.0, step: 0.1 },
    { key: 'clearance', label: 'clearance/side (mm)', type: 'number', default: 0.2, min: 0.0, max: 0.6, step: 0.05 },
  ],
  drawPreview2D: drawClipPreview2D,
  buildObjects: (params, wireframe) => clip3dBuilder.buildObjects(params, wireframe),
  buildSTLGeometry: (params) => clip3dBuilder.buildSTLGeometry(params),
});
