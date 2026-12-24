import {
  drawHeadbandExamplePreview2D,
  headbandExample3dBuilder,
  type HeadbandExampleParams,
} from '../builders/headbandExample3dBuilder';
import { defineModelPlugin, type ModelParams } from './modelPlugin';

export const headbandPlugin = defineModelPlugin<HeadbandExampleParams & ModelParams>({
  id: 'headband-daisy',
  label: 'Headband (Daisy)',
  params: [
    { key: 'assembled', label: 'assembled preview', type: 'boolean', default: false },
    { key: 'headbandWidthMm', label: 'headbandWidth (mm)', type: 'number', default: 138, min: 100, max: 160, step: 1 },
    { key: 'bandThicknessMm', label: 'bandThickness (mm)', type: 'number', default: 2.6, min: 1.8, max: 5.0, step: 0.2 },
    { key: 'bandHeightMm', label: 'bandHeight (mm)', type: 'number', default: 7.5, min: 5, max: 16, step: 0.5 },
    { key: 'topperHeightMm', label: 'topperHeight (mm)', type: 'number', default: 3.8, min: 2.0, max: 8.0, step: 0.2 },
    { key: 'springHeightMm', label: 'springHeight (mm)', type: 'number', default: 3.0, min: 1.4, max: 6.0, step: 0.2 },
    { key: 'springLengthMm', label: 'springLength (mm)', type: 'number', default: 28, min: 16, max: 45, step: 1 },
    { key: 'badgeRadiusMm', label: 'daisyRadius (mm)', type: 'number', default: 18, min: 10, max: 30, step: 1 },
    { key: 'clearanceMm', label: 'clearance (mm)', type: 'number', default: 0.2, min: 0.0, max: 0.6, step: 0.05 },
    { key: 'comfortTeeth', label: 'comfortTeeth', type: 'boolean', default: true },
  ],
  drawPreview2D: drawHeadbandExamplePreview2D,
  buildObjects: (params, wireframe) => headbandExample3dBuilder.buildObjects(params, wireframe),
  buildSTLGeometry: (params) => headbandExample3dBuilder.buildSTLGeometry(params),
});
