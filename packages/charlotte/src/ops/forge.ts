/** The forge a config names, loaded through the Adapters port; `undefined` for none. */
import { Effect } from 'effect';
import type { CharlotteConfig } from '../config';
import { ConfigError } from '../errors';
import { Adapters, type ForgeAdapter } from '../ports/Adapter';

export const forgeAdapterOf = Effect.fnUntraced(function* (config: CharlotteConfig) {
  const name = config.forge?.adapter ?? 'none';
  if (name === 'none') return undefined;
  const module = yield* (yield* Adapters).load(name);
  if (!module.forge) return yield* new ConfigError({ message: `adapter "${name}" has no forge` });
  return module.forge satisfies ForgeAdapter;
});
