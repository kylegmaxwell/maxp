import { drawLidPreview2D, lid3dBuilder, type LidParams } from '../builders/lid3dBuilder';
import { defineModelPlugin, type ModelParams } from './modelPlugin';

export const lidPlugin = defineModelPlugin<LidParams & ModelParams>({
  id: 'lid',
  label: 'Lid',
  params: [
    { key: 'innerDiameter', label: 'innerDiameter (mm)', type: 'number', default: 75.5, min: 40, max: 120, step: 0.5 },
    { key: 'lipHeight', label: 'lipHeight (mm)', type: 'number', default: 10, min: 4, max: 25, step: 0.5 },
  ],
  drawPreview2D: drawLidPreview2D,
  buildObjects: (params, wireframe) => lid3dBuilder.buildObjects(params, wireframe),
  buildSTLGeometry: (params) => lid3dBuilder.buildSTLGeometry(params),
});
