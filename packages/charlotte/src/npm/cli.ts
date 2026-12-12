#!/usr/bin/env node
/**
 * `charlotte-npm publish`: a deploy target's command for an npm package. It
 * reads the release from `CHARLOTTE_VERSION` and `CHARLOTTE_PRERELEASE`, and
 * `CHARLOTTE_DRY_RUN=1` goes as far as `npm publish --dry-run`.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { Effect, Option } from 'effect';
import { Argument, Command, Flag } from 'effect/cli';
import pkg from '../../package.json' with { type: 'json' };
import { deployEnv } from '../deployEnv';
import { fail, reportFailure } from '../kit/kit';
import { publishPackage } from './blocks';

const optional = (name: string, description: string) =>
  Flag.String(name).pipe(Flag.withDescription(description), Flag.optional);

const publishCommand = Command.make(
  'publish',
  {
    package: Flag.String('package').pipe(Flag.withDescription("The package's folder")),
    build: optional('build', 'A shell command run before packing, e.g. "bun run build"'),
    pack: Flag.Literals('pack', ['npm', 'bun']).pipe(
      Flag.withDescription('Who packs; bun writes out catalog: and workspace: versions'),
      Flag.withDefault('npm' as const),
    ),
    imports: Flag.String('imports').pipe(
      Flag.withDescription(
        'How the try-out project loads the package: esm,cjs (the default), esm, cjs or none',
      ),
      Flag.withDefault('esm,cjs'),
    ),
    exports: Flag.String('export').pipe(
      Flag.withDescription(
        'A named export the package must have, in every import style tried; repeatable',
      ),
      Flag.atLeast(0),
    ),
    smoke: optional(
      'smoke',
      'A shell command run in the try-out project, e.g. "npx my-cli --version"',
    ),
    access: Flag.Literals('access', ['public', 'restricted']).pipe(
      Flag.withDefault('public' as const),
    ),
    prereleaseTag: Flag.String('prerelease-tag').pipe(
      Flag.withDescription('The dist-tag for a pre-release'),
      Flag.withDefault('next'),
    ),
    provenance: Flag.Boolean('provenance').pipe(
      Flag.withDescription('Publish with --provenance (npm trusted publishing)'),
      Flag.withDefault(false),
    ),
    args: Argument.String('args').pipe(
      Argument.withDescription('After --: added to npm publish'),
      Argument.variadic({ min: 0 }),
    ),
  },
  (o) =>
    Effect.gen(function* () {
      const env = deployEnv();
      const imports = o.imports === 'none' ? [] : o.imports.split(',').map((s) => s.trim());
      const bad = imports.filter((i) => i !== 'esm' && i !== 'cjs');
      if (bad.length > 0)
        return yield* fail(`--imports takes esm, cjs or none, not ${bad.join(', ')}`);
      if (o.exports.length > 0 && imports.length === 0)
        return yield* fail('--export needs an import style to check it in, not --imports none');
      yield* publishPackage({
        package: o.package,
        version: env.version,
        prerelease: env.prerelease,
        build: Option.getOrUndefined(o.build),
        pack: o.pack,
        imports: imports as ('esm' | 'cjs')[],
        exports: o.exports,
        smoke: Option.getOrUndefined(o.smoke),
        access: o.access,
        prereleaseTag: o.prereleaseTag,
        provenance: o.provenance,
        dryRun: env.dryRun,
        args: o.args,
      });
    }).pipe(reportFailure),
).pipe(Command.withDescription('Check, build, pack, try and publish a package to npm'));

Command.make('charlotte-npm').pipe(
  Command.withDescription("charlotte's npm building blocks, as a command"),
  Command.withSubcommands([publishCommand]),
  Command.run({ version: pkg.version }),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
