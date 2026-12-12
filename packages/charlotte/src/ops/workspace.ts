/** Reading and writing the repository's files through Effect's FileSystem, rooted at the repo. */
import { Effect, FileSystem, Path, Schema } from 'effect';
import { CHANGES_DIR, CharlotteConfig, CONFIG_PATH, FORGE_REPLACED } from '../config';
import { type ParseResult, parseChangeFile } from '../core/changes';
import { deployConfigProblems } from '../core/deploy';
import { isTimeZone } from '../core/changelog';
import { releaseConfigProblems } from '../core/policy';
import { ConfigError, FileError } from '../errors';
import { Repo } from '../ports/Repo';

export const absolute = Effect.fnUntraced(function* (relative: string) {
  const root = yield* (yield* Repo).root;
  return (yield* Path.Path).resolve(root, relative);
});

export const readFile = Effect.fnUntraced(function* (relative: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* absolute(relative);
  return yield* fs
    .readFileString(path)
    .pipe(Effect.mapError((e) => new FileError({ path: relative, message: e.message })));
});

export const readFileIfExists = Effect.fnUntraced(function* (relative: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* absolute(relative);
  const exists = yield* fs
    .exists(path)
    .pipe(Effect.mapError((e) => new FileError({ path: relative, message: e.message })));
  return exists ? yield* readFile(relative) : undefined;
});

export const writeFile = Effect.fnUntraced(function* (relative: string, contents: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* absolute(relative);
  const dir = (yield* Path.Path).dirname(path);
  yield* fs
    .makeDirectory(dir, { recursive: true })
    .pipe(Effect.mapError((e) => new FileError({ path: relative, message: e.message })));
  yield* fs
    .writeFileString(path, contents)
    .pipe(Effect.mapError((e) => new FileError({ path: relative, message: e.message })));
});

export const removeFile = Effect.fnUntraced(function* (relative: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* absolute(relative);
  yield* fs
    .remove(path)
    .pipe(Effect.mapError((e) => new FileError({ path: relative, message: e.message })));
});

const decodeConfig = Schema.decodeUnknownEffect(Schema.fromJsonString(CharlotteConfig));

export const loadConfig = Effect.fnUntraced(function* () {
  const text = yield* readFileIfExists(CONFIG_PATH);
  if (text === undefined)
    return yield* new ConfigError({ message: `no ${CONFIG_PATH} in this repository` });
  const config = yield* decodeConfig(text).pipe(
    Effect.mapError((e) => new ConfigError({ message: `${CONFIG_PATH}: ${e.message}` })),
  );
  if (config.forge !== undefined)
    return yield* new ConfigError({ message: `${CONFIG_PATH}: ${FORGE_REPLACED}` });
  for (const id of Object.keys(config.products)) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id))
      return yield* new ConfigError({
        message: `product id "${id}" must be lowercase letters, digits and dashes`,
      });
  }
  const problems = [
    ...(config.timeZone !== undefined && !isTimeZone(config.timeZone)
      ? [`timeZone "${config.timeZone}" is not an IANA time zone, such as America/Vancouver`]
      : []),
    ...releaseConfigProblems(config),
    ...deployConfigProblems(config),
  ];
  if (problems.length > 0)
    return yield* new ConfigError({ message: `${CONFIG_PATH}: ${problems.join('; ')}` });
  return config;
});

export const productOf = Effect.fnUntraced(function* (config: CharlotteConfig, id: string) {
  const product = config.products[id];
  if (!product)
    return yield* new ConfigError({
      message: `"${id}" is not a product; the config has ${Object.keys(config.products).join(', ')}`,
    });
  return product;
});

/** Every change file in the changes folder, parsed. A README there is left alone. */
export const readChanges = Effect.fnUntraced(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* absolute(CHANGES_DIR);
  const exists = yield* fs
    .exists(dir)
    .pipe(Effect.mapError((e) => new FileError({ path: CHANGES_DIR, message: e.message })));
  if (!exists) return [];
  const names = yield* fs
    .readDirectory(dir)
    .pipe(Effect.mapError((e) => new FileError({ path: CHANGES_DIR, message: e.message })));
  const results: ParseResult[] = [];
  for (const name of names
    .filter((n) => n.endsWith('.md') && n.toLowerCase() !== 'readme.md')
    .sort()) {
    results.push(parseChangeFile(name, yield* readFile(`${CHANGES_DIR}/${name}`)));
  }
  return results;
});
