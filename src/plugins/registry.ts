import { clipPlugin } from './clipPlugin';
import { headbandPlugin } from './headbandPlugin';
import { lidPlugin } from './lidPlugin';
import type { ModelParams, ModelPlugin } from './modelPlugin';

type PluginModule = {
  default?: ModelPlugin<any>;
  plugin?: ModelPlugin<any>;
};

// Auto-discover git-ignored local model projects at projects/<name>/index.ts.
// When projects/ does not exist (e.g. clean clone or CI), this resolves to {}.
const localModules = import.meta.glob<PluginModule>('../../projects/*/index.ts', {
  eager: true,
});

const localPlugins: ModelPlugin<ModelParams>[] = Object.values(localModules)
  .map((mod) => mod.default ?? mod.plugin)
  .filter((plugin): plugin is ModelPlugin<ModelParams> => Boolean(plugin));

/** All registered static 3D model plugins (built-in + local projects/). */
export const MODEL_PLUGINS: readonly ModelPlugin<ModelParams>[] = [
  lidPlugin as unknown as ModelPlugin<ModelParams>,
  clipPlugin as unknown as ModelPlugin<ModelParams>,
  headbandPlugin as unknown as ModelPlugin<ModelParams>,
  ...localPlugins,
];

const pluginById = new Map<string, ModelPlugin<ModelParams>>(
  MODEL_PLUGINS.map((plugin) => [plugin.id, plugin]),
);

export function getModelPlugin(id: string): ModelPlugin<ModelParams> | undefined {
  return pluginById.get(id);
}
