/** Running a product's bump conditions, and the values `outputChanged` ones store with each release. */
import { Effect } from 'effect';
import { type BumpCondition, conditionOutputPath, type Product, tagPrefixOf } from '../config';
import { capLines, diffLines, newestTag, normalizeOutput } from '../core/conditions';
import type { ConditionOutcome } from '../core/policy';
import { ConditionError } from '../errors';
import { Commands } from '../ports/Commands';
import { Repo } from '../ports/Repo';
import { readFileIfExists } from './workspace';

const commandOf = (c: BumpCondition) => ('exitCode' in c ? c.exitCode : c.outputChanged);

const runCondition = Effect.fnUntraced(function* (options: {
  readonly id: string;
  readonly condition: BumpCondition;
  readonly env: Record<string, string>;
}) {
  const { id, condition } = options;
  const command = commandOf(condition);
  const fail = (message: string) =>
    new ConditionError({ product: id, condition: condition.name, message });
  const result = yield* (yield* Commands)
    .run({ command, env: options.env })
    .pipe(Effect.mapError((e) => fail(e.message)));
  const okCodes = 'exitCode' in condition ? [0, 1] : [0];
  if (!okCodes.includes(result.exitCode))
    return yield* fail(
      `${command.join(' ')} exited ${result.exitCode}: ${result.stderr.trim() || result.stdout.trim()}`,
    );
  return result;
});

const envFor = Effect.fnUntraced(function* (id: string, product: Product) {
  const prefix = tagPrefixOf(id, product);
  const lastTag = newestTag(prefix, yield* (yield* Repo).tagsWithPrefix(prefix));
  const env: Record<string, string> = {
    CHARLOTTE_PRODUCT: id,
    ...(lastTag === undefined ? {} : { CHARLOTTE_LAST_TAG: lastTag }),
  };
  return { env, lastTag };
});

/** Runs every condition of a product and compares `outputChanged` ones with the stored values. */
export const evaluateConditions = Effect.fnUntraced(function* (id: string, product: Product) {
  const conditions = product.bumpConditions ?? [];
  const outcomes: ConditionOutcome[] = [];
  if (conditions.length === 0) return outcomes;
  const { env, lastTag } = yield* envFor(id, product);
  for (const condition of conditions) {
    const { name, bump } = condition;
    if ('exitCode' in condition) {
      if (lastTag === undefined) {
        outcomes.push({
          _tag: 'Met',
          name,
          bump,
          baseline: false,
          reasons: [`${name}: ${id} has no earlier release to compare with`],
        });
        continue;
      }
      const result = yield* runCondition({ id, condition, env });
      if (result.exitCode === 1) outcomes.push({ _tag: 'NotMet', name, bump });
      else
        outcomes.push({
          _tag: 'Met',
          name,
          bump,
          baseline: true,
          reasons: [
            `${name} says ${id} needs at least a ${bump} since ${lastTag}`,
            ...capLines(result.stdout.split('\n').filter((l) => l.trim() !== '')).map(
              (l) => `  ${l}`,
            ),
          ],
        });
      continue;
    }
    const output = normalizeOutput((yield* runCondition({ id, condition, env })).stdout);
    const stored = yield* readFileIfExists(conditionOutputPath(id, name));
    if (stored === undefined)
      outcomes.push({
        _tag: 'Met',
        name,
        bump,
        baseline: false,
        reasons: [
          `${name}: no value is stored from an earlier release, so a change can’t be ruled out`,
        ],
      });
    else if (normalizeOutput(stored) === output) outcomes.push({ _tag: 'NotMet', name, bump });
    else
      outcomes.push({
        _tag: 'Met',
        name,
        bump,
        baseline: true,
        reasons: [
          `${name} changed since the last release:`,
          ...diffLines(normalizeOutput(stored), output).map((l) => `  ${l}`),
        ],
      });
  }
  return outcomes;
});

/** The values a release stores: each `outputChanged` condition's output, by its file. */
export const conditionOutputs = Effect.fnUntraced(function* (id: string, product: Product) {
  const outputs = new Map<string, string>();
  const conditions = (product.bumpConditions ?? []).filter((c) => 'outputChanged' in c);
  if (conditions.length === 0) return outputs;
  const { env } = yield* envFor(id, product);
  for (const condition of conditions) {
    const result = yield* runCondition({ id, condition, env });
    outputs.set(conditionOutputPath(id, condition.name), normalizeOutput(result.stdout));
  }
  return outputs;
});
