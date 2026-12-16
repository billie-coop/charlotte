import readme from "../../../packages/charlotte/README.md?raw";
import { type DocPage, splitReadme } from "./markdown";

/** The docs pages: charlotte's README, a page per h2, in its order. */
export const DOCS = splitReadme(readme);

export const DOC_PAGES = DOCS.pages;

export const findPage = (id: string): DocPage | undefined =>
	DOC_PAGES.find((p) => p.id === id);
