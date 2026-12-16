import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [react(), tailwindcss()],
	// Set DOCS_BASE for subpath deploys (GitHub Pages uses /charlotte/)
	base: process.env.DOCS_BASE || "/",
	// Off the common dev ports, next to seaq (5417), serenity-now (5418) and space-elevator (5419).
	// The docs pages import @billie-coop/charlotte/README.md, which resolves to
	// packages/charlotte, outside this app.
	server: { port: 5420, fs: { allow: ["../.."] } },
	preview: { port: 5420 },
});
