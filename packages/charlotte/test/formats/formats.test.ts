import { describe, expect, it } from 'vite-plus/test';
import { selfCheck } from '../../src/core/selfCheck';
import { formatFor, writeJsonKey } from '../../src/formats/formats';

const appJson = `{
  "expo": {
    "name": "Demo",
    "version": "1.20.0",
    "assetBundlePatterns": [
      "**/*"
    ],
    "ios": {
      "buildNumber": "580012000"
    },
    "android": {
      "versionCode": 580012000
    }
  }
}
`;

const zon = `.{
    .name = .demo,
    .version = "1.1.0",
    .minimum_zig_version = "0.16.0",
}
`;

const expo = formatFor({ file: 'app.json', format: 'expo-app' });

describe('expo-app', () => {
  it('keeps the file byte for byte when the version is the same', () => {
    expect(expo.write(appJson, '1.20.0')).toBe(appJson);
  });
  it('writes the app version and nothing else', () => {
    const next = expo.write(appJson, '1.21.0');
    expect(expo.read(next)).toBe('1.21.0');
    expect(next).toBe(appJson.replace('"version": "1.20.0"', '"version": "1.21.0"'));
  });
});

describe('derived fields', () => {
  it('keeps a number a number, and a string a string', () => {
    const next = writeJsonKey(
      writeJsonKey(appJson, 'expo.android.versionCode', '580012100'),
      'expo.ios.buildNumber',
      '580012100',
    );
    expect(JSON.parse(next).expo.android.versionCode).toBe(580012100);
    expect(JSON.parse(next).expo.ios.buildNumber).toBe('580012100');
  });
  it('refuses text where a number is', () => {
    expect(() => writeJsonKey(appJson, 'expo.android.versionCode', '1.2')).toThrow('number');
  });
});

describe('zon', () => {
  const format = formatFor({ file: 'build.zig.zon', format: 'zon' });
  it('rewrites .version and nothing else', () => {
    const next = format.write(zon, '1.2.0');
    expect(next).toBe(zon.replace('"1.1.0"', '"1.2.0"'));
    expect(format.read(next)).toBe('1.2.0');
  });
});

describe('cmake', () => {
  const format = formatFor({ file: 'CMakeLists.txt', format: 'cmake' });
  const cmake = `cmake_minimum_required(VERSION 3.22)
project(Demo VERSION 0.0.60 LANGUAGES CXX)
FetchContent_Declare(juce VERSION 8.0.0)
`;
  it('rewrites the project version and nothing else', () => {
    expect(format.read(cmake)).toBe('0.0.60');
    const next = format.write(cmake, '0.1.0');
    expect(next).toBe(cmake.replace('0.0.60', '0.1.0'));
  });
  it('finds a project call split over lines', () => {
    expect(format.read('project(\n  Demo\n  VERSION 1.2.3\n)\n')).toBe('1.2.3');
  });
  it('refuses a file with no project version, or two', () => {
    expect(() => format.read('project(Demo)\n')).toThrow('no project');
    expect(() => format.read('project(A VERSION 1.0.0)\nproject(B VERSION 2.0.0)\n')).toThrow(
      'more than one',
    );
  });
});

describe('json', () => {
  it('writes a nested key', () => {
    const format = formatFor({ file: 'x.json', format: 'json', key: 'meta.version' });
    const next = format.write('{\n\t"meta": { "version": "0.1.0" }\n}\n', '0.2.0');
    expect(next).toBe('{\n\t"meta": {\n\t\t"version": "0.2.0"\n\t}\n}\n');
  });
});

describe('selfCheck', () => {
  const file = { file: 'app.json', format: 'expo-app' as const };
  const build = {
    file: 'app.json',
    format: 'json' as const,
    key: 'expo.android.versionCode',
    value: '{sdk}{major:3}{minor:2}{patch:2}',
    increasing: true,
  };
  it('passes a correct release', () => {
    const after = writeJsonKey(expo.write(appJson, '1.21.0'), build.key, '580012100');
    expect(
      selfCheck({
        files: [
          { file, before: appJson, after, expected: '1.21.0' },
          { file: build, before: appJson, after, expected: '580012100' },
        ],
        changedFiles: ['app.json'],
        plannedFiles: ['app.json'],
      }),
    ).toEqual([]);
  });
  it('catches a wrong version, a derived field that went down and a stray file', () => {
    const after = writeJsonKey(appJson, build.key, '570000000');
    const problems = selfCheck({
      files: [
        { file, before: appJson, after, expected: '1.21.0' },
        { file: build, before: appJson, after, expected: '570000000' },
      ],
      changedFiles: ['app.json', 'other.ts'],
      plannedFiles: ['app.json'],
    });
    expect(problems).toEqual([
      'app.json says 1.20.0, not 1.21.0',
      'app.json expo.android.versionCode went from 580012000 to 570000000; it must go up',
      'other.ts changed but is not part of the release',
    ]);
  });
});
