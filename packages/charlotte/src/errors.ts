import { Schema } from "effect";

export class ConfigError extends Schema.TaggedError<ConfigError>()(
	"ConfigError",
	{
		message: Schema.String,
	},
) {}

export class FileError extends Schema.TaggedError<FileError>()("FileError", {
	path: Schema.String,
	message: Schema.String,
}) {}

export class RepoError extends Schema.TaggedError<RepoError>()("RepoError", {
	message: Schema.String,
}) {}

/** A program could not be started. */
export class CommandError extends Schema.TaggedError<CommandError>()(
	"CommandError",
	{
		message: Schema.String,
	},
) {}

/** A bump condition's script failed or could not run. */
export class ConditionError extends Schema.TaggedError<ConditionError>()(
	"ConditionError",
	{
		product: Schema.String,
		condition: Schema.String,
		message: Schema.String,
	},
) {}

export class ForgeError extends Schema.TaggedError<ForgeError>()("ForgeError", {
	message: Schema.String,
}) {}

/** The rules say no: a bump smaller than a condition needs, a major nobody confirmed, a broken self-check. */
export class ReleaseRefused extends Schema.TaggedError<ReleaseRefused>()(
	"ReleaseRefused",
	{
		reasons: Schema.Array(Schema.String),
	},
) {}

/** The deploy rules say no: not at the newest tag, a dependency not live, production outside CI. */
export class DeployRefused extends Schema.TaggedError<DeployRefused>()(
	"DeployRefused",
	{
		reasons: Schema.Array(Schema.String),
	},
) {}

/** The deploy command ran and failed; nothing was recorded. */
export class DeployFailed extends Schema.TaggedError<DeployFailed>()(
	"DeployFailed",
	{
		product: Schema.String,
		message: Schema.String,
	},
) {}

export class CheckFailed extends Schema.TaggedError<CheckFailed>()(
	"CheckFailed",
	{
		problems: Schema.Array(Schema.String),
	},
) {}

export type CharlotteError =
	| ConfigError
	| FileError
	| RepoError
	| ConditionError
	| ForgeError
	| ReleaseRefused
	| DeployRefused
	| DeployFailed
	| CheckFailed;
