/**
 * Version-file formats: pure read and write of the version inside a file's
 * text. Each keeps the rest of the file as it was, as far as the format lets
 * it (JSON is re-serialised with the file's own indent and final newline).
 */
import type { VersionFile } from '../config';

export class FormatError extends Error {}

export interface VersionFormat {
  readonly read: (contents: string) => string;
  readonly write: (contents: string, version: string) => string;
}

type Json = { [key: string]: unknown };

const isJsonObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseJson = (contents: string): Json => {
  const value: unknown = JSON.parse(contents);
  if (!isJsonObject(value)) throw new FormatError('expected a JSON object');
  return value;
};

/** The indent of a JSON file's first indented key, e.g. `"\t"`; `undefined` when nothing is indented. */
export const jsonIndentOf = (contents: string): string | undefined =>
  /^[ \t]+(?=")/m.exec(contents)?.[0];

const serializeJson = (original: string, value: Json): string => {
  const indent = jsonIndentOf(original) ?? '  ';
  const newline = original.endsWith('\n') ? '\n' : '';
  return JSON.stringify(value, null, indent) + newline;
};

const getPath = (value: Json, path: readonly string[]): unknown =>
  path.reduce<unknown>((at, key) => (isJsonObject(at) ? at[key] : undefined), value);

const objectAt = (value: Json, path: readonly string[], file: string): Json => {
  const at = getPath(value, path);
  if (!isJsonObject(at))
    throw new FormatError(`${file}: no object at ${path.join('.') || '(root)'}`);
  return at;
};

const jsonFormat = (keyPath: string): VersionFormat => {
  const path = keyPath.split('.');
  return {
    read: (contents) => {
      const v = getPath(parseJson(contents), path);
      if (typeof v !== 'string') throw new FormatError(`no string at ${keyPath}`);
      return v;
    },
    write: (contents, version) => writeJsonKey(contents, keyPath, version),
  };
};

/**
 * Writes `text` at a dot path, keeping the rest of the file. When a number is
 * there now, a number is written, so `"versionCode": 580013806` stays numeric.
 */
export const writeJsonKey = (contents: string, keyPath: string, text: string): string => {
  const path = keyPath.split('.');
  const last = path[path.length - 1] ?? '';
  const json = parseJson(contents);
  const parent = objectAt(json, path.slice(0, -1), keyPath);
  if (typeof parent[last] === 'number') {
    if (!/^\d+$/.test(text))
      throw new FormatError(`${keyPath} holds a number; "${text}" isn't one`);
    parent[last] = Number(text);
  } else parent[last] = text;
  return serializeJson(contents, json);
};

// Anchored like apps' build scripts read it; `.minimum_zig_version` doesn't match.
const ZON_VERSION = /^([ \t]*\.version[ \t]*=[ \t]*")([^"]*)(")/m;

const zonFormat: VersionFormat = {
  read: (contents) => {
    const match = ZON_VERSION.exec(contents);
    if (!match) throw new FormatError('no .version field');
    return match[2] ?? '';
  },
  write: (contents, version) => {
    if (!ZON_VERSION.test(contents)) throw new FormatError('no .version field');
    return contents.replace(ZON_VERSION, `$1${version}$3`);
  },
};

// `project(<name> VERSION x.y.z …)`, the one top-level call; other commands'
// VERSION arguments (cmake_minimum_required, FetchContent) are left alone.
const CMAKE_PROJECT_VERSION = /^([ \t]*project[ \t]*\([^)]*?\bVERSION[ \t]+)([^\s)]+)/gim;

const cmakeMatch = (contents: string): RegExpExecArray => {
  const matches = [...contents.matchAll(CMAKE_PROJECT_VERSION)];
  const [match] = matches;
  if (!match) throw new FormatError('no project(… VERSION …) call');
  if (matches.length > 1) throw new FormatError('more than one project(… VERSION …) call');
  return match;
};

const cmakeFormat: VersionFormat = {
  read: (contents) => cmakeMatch(contents)[2] ?? '',
  write: (contents, version) => {
    const match = cmakeMatch(contents);
    const start = match.index + (match[1]?.length ?? 0);
    return contents.slice(0, start) + version + contents.slice(start + (match[2]?.length ?? 0));
  },
};

const expoAppFormat: VersionFormat = jsonFormat('expo.version');

export const formatFor = (file: VersionFile): VersionFormat => {
  switch (file.format) {
    case 'json':
      return jsonFormat(file.key ?? 'version');
    case 'zon':
      return zonFormat;
    case 'expo-app':
      return expoAppFormat;
    case 'cmake':
      return cmakeFormat;
  }
};

/** Reads a dot path from JSON text: a derived field's current value, or a template input. */
export const readJsonKey = (contents: string, keyPath: string): unknown =>
  getPath(parseJson(contents), keyPath.split('.'));
