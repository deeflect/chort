import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "chort-site",
		compatibilityDate: "2026-11-01",
		entrypoint: "./worker.ts",
		workersDev: false,
		previewUrls: false,
		assets: {
			notFoundHandling: "404-page",
			runWorkerFirst: [
				"/*",
				"!/_astro/*",
				"!/assets/*",
				"!/img/*",
				"!/images/*",
				"!/logos/*",
				"!/og/*",
				"!/fonts/*",
				"!/social/*",
				"!/icons/*",
				"!/favicon*",
			],
		},
		domains: [
			"chort.design",
			"www.chort.design",
		],
		env: {
			AGENT_EDGE: bindings.worker({ worker: "agent-edge" }),
			REPORT_REPO: bindings.text("deeflect/chort-reports"),
			REPORT_LIMIT: bindings.rateLimit({
				namespace: "1001",
				simple: {
					limit: 5,
					period: 60,
				},
			}),
			REPORT_GLOBAL_LIMIT: bindings.rateLimit({
				namespace: "1002",
				simple: {
					limit: 30,
					period: 60,
				},
			}),
			ASSETS: bindings.assets(),
		},
	},
});
