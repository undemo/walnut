import { mkdirSync } from "node:fs";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, dialog } from "electron";
import manifest from "./package.json" with { type: "json" };

const root = app.getAppPath();
const { id, platform } = manifest.tex;
const bundle = join(root, "tex", id);
const texBin = join(root, "texlive", "bin", platform);
const biber = join(root, "tools", "biber");
const cache = join(process.env.LOCALAPPDATA, "Leaf", "cache");
Object.assign(process.env, {
	LEAF_HOST: "127.0.0.1",
	LEAF_PORT: "0",
	LEAF_NATIVE_PATH: join(root, "native", "leaf.node"),
	LEAF_WEB_DIR: join(root, "web"),
	LEAF_TEXPRESSO: join(root, "live", "texpresso.exe"),
	LEAF_TEX_BUNDLE: bundle,
	LEAF_TEX_BUNDLE_URL: pathToFileURL(bundle).href,
	LEAF_XDVIPDFMX: join(texBin, "xdvipdfmx.exe"),
	LEAF_TECTONIC: join(root, "tools", "tectonic", "tectonic.exe"),
	LEAF_BIBER: join(biber, "biber.exe"),
	LEAF_MUTOOL: join(root, "tools", "mupdf", "mutool.exe"),
	PATH: [texBin, biber, process.env.PATH].join(delimiter),
	XDG_CACHE_HOME: cache,
	TECTONIC_CACHE_DIR: join(cache, "tectonic", id),
});

function saveOnQuit(window, service) {
	let saving = false;
	async function quit(event) {
		event.preventDefault();
		if (saving) return;
		saving = true;
		try {
			await service.close();
		} catch (error) {
			saving = false;
			dialog.showErrorBox(
				"保存失败",
				`${error.message}\n请解决问题后重新关闭窗口。`,
			);
			return;
		}
		app.off("before-quit", quit);
		window.off("close", quit);
		app.quit();
	}
	app.on("before-quit", quit);
	window.on("close", quit);
}

app.whenReady().then(async () => {
	const library =
		process.env.WALNUT_LIBRARY || join(app.getPath("documents"), "walnut");
	mkdirSync(library, { recursive: true });

	// The native binding and web server read their paths during module loading.
	const { serve } = await import("./app/main.js");
	const service = await serve(
		library,
		Number(process.env.LEAF_PORT),
		process.env.LEAF_HOST,
	);
	const window = new BrowserWindow({
		width: 1360,
		height: 900,
		autoHideMenuBar: true,
		webPreferences: {
			nodeIntegration: false,
			contextIsolation: true,
			sandbox: true,
		},
	});
	saveOnQuit(window, service);
	await window.loadURL(service.url.href);
});
