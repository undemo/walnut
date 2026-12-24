import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import {
	app,
	BrowserWindow,
	dialog,
	ipcMain,
	Menu,
	screen,
	session,
	shell,
} from "electron";

const windows = process.platform === "win32";
const mac = process.platform === "darwin";
const root = app.getAppPath();
const settings = join(app.getPath("userData"), "desktop.json");

function configure() {
	const seed = join(root, "tex-base-2026");
	const texBin = join(seed, "bin");
	const bin = join(root, "bin");
	const exe = (name) => join(bin, windows ? `${name}.exe` : name);
	const cache = windows
		? join(process.env.LOCALAPPDATA, "Leaf", "cache")
		: join(app.getPath("userData"), "cache");
	Object.assign(process.env, {
		LEAF_NATIVE_PATH: join(root, "native", "leaf.node"),
		LEAF_WEB_DIR: join(root, "web"),
		LEAF_TEXPRESSO: exe("texpresso"),
		LEAF_TEX_SEED: seed,
		LEAF_XZ: exe("xz"),
		LEAF_XDVIPDFMX: join(texBin, windows ? "xdvipdfmx.exe" : "xdvipdfmx"),
		LEAF_TECTONIC: exe("tectonic"),
		LEAF_MUTOOL: exe("mutool"),
		PATH: [texBin, bin, process.env.PATH].join(delimiter),
		XDG_CACHE_HOME: cache,
		TECTONIC_CACHE_DIR: join(cache, "tectonic", "2026"),
	});
	if (mac) process.env.FONTCONFIG_FILE = join(root, "lib", "fonts.conf");
	if (windows) process.env.LEAF_MAGIC = join(bin, "magic.mgc");
}

function attach(window, service, library, state) {
	const web = window.webContents;
	const internal = (url) => url.origin === service.url.origin;
	const trusted = (event) =>
		event.sender === web &&
		event.senderFrame === web.mainFrame &&
		internal(new URL(web.getURL()));
	const external = (url) => {
		if (["http:", "https:"].includes(url.protocol))
			void shell.openExternal(url.href);
	};
	web.on("will-navigate", (event, href) => {
		const url = new URL(href);
		if (internal(url) && url.pathname === "/") return;
		event.preventDefault();
		if (!internal(url)) external(url);
	});
	web.setWindowOpenHandler(({ url: href }) => {
		const url = new URL(href);
		if (!internal(url)) external(url);
		else if (url.pathname === "/file") {
			try {
				shell.showItemInFolder(
					service.revealPath(
						url.searchParams.get("project"),
						url.searchParams.get("path"),
					),
				);
			} catch (error) {
				dialog.showErrorBox("无法显示文件", error.message);
			}
		} else if (url.pathname === "/") void window.loadURL(href);
		else web.downloadURL(href);
		return { action: "deny" };
	});
	web.on("before-input-event", (event, input) => {
		if (
			input.key === "F5" ||
			((input.meta || input.control) && input.code === "KeyR")
		)
			event.preventDefault();
	});
	web.on("context-menu", (_event, { isEditable, selectionText, editFlags }) => {
		if (!isEditable && !selectionText) return;
		const items = [{ role: "copy", label: "复制", enabled: editFlags.canCopy }];
		if (isEditable) {
			items.unshift({ role: "cut", label: "剪切", enabled: editFlags.canCut });
			items.push({ role: "paste", label: "粘贴", enabled: editFlags.canPaste });
		}
		Menu.buildFromTemplate(items).popup({ window });
	});
	ipcMain.on("edit", (event, command) => {
		if (trusted(event) && ["cut", "copy", "paste"].includes(command))
			web[command]();
	});
	ipcMain.on("title-color", (event, symbolColor) => {
		if (windows && trusted(event) && /^#[0-9a-f]{6}$/i.test(symbolColor))
			window.setTitleBarOverlay({ symbolColor });
	});
	ipcMain.on("library", (event) => {
		event.returnValue = trusted(event) ? library : null;
	});
	ipcMain.handle("reveal", (event, id) => {
		if (trusted(event)) shell.showItemInFolder(service.revealPath(id));
	});
	let saving = false;
	let nextLibrary;
	async function quit(event) {
		event.preventDefault();
		if (saving) return;
		saving = true;
		try {
			await service.close();
			writeFileSync(
				settings,
				JSON.stringify({
					library: nextLibrary ?? state.library,
					bounds: window.getNormalBounds(),
					maximized: window.isMaximized(),
				}),
			);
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
		if (nextLibrary) {
			delete process.env.WALNUT_LIBRARY;
			app.relaunch();
		}
		app.quit();
	}
	app.on("before-quit", quit);
	window.on("close", quit);
	ipcMain.handle("choose-library", async (event) => {
		if (!trusted(event)) return;
		const { filePaths } = await dialog.showOpenDialog(window, {
			title: "选择论文库",
			defaultPath: library,
			properties: ["openDirectory", "createDirectory"],
		});
		const [dir] = filePaths;
		if (!dir || dir === library) return;
		if (existsSync(join(dir, "main.tex")))
			return dialog.showErrorBox(
				"请选择论文库文件夹",
				"所选文件夹是单篇论文，请选择它的上级目录。",
			);
		const { response } = await dialog.showMessageBox(window, {
			message: "切换论文库并重新启动？",
			detail: `${dir}\n现有论文仍保留在原位置。`,
			buttons: ["切换并重启", "取消"],
			cancelId: 1,
		});
		if (response === 0) {
			nextLibrary = dir;
			app.quit();
		}
	});
}

async function start() {
	configure();
	const state = existsSync(settings)
		? JSON.parse(readFileSync(settings, "utf8"))
		: {};
	const library =
		process.env.WALNUT_LIBRARY ||
		state.library ||
		join(app.getPath("documents"), "walnut");
	const bounds = state.bounds;
	const visible =
		bounds &&
		screen
			.getAllDisplays()
			.some(
				({ workArea: d }) =>
					bounds.x + bounds.width > d.x + 80 &&
					bounds.x < d.x + d.width - 80 &&
					bounds.y >= d.y &&
					bounds.y < d.y + d.height - 34,
			);
	Menu.setApplicationMenu(
		mac
			? Menu.buildFromTemplate([
					{ role: "appMenu" },
					{ role: "editMenu" },
					{ role: "windowMenu" },
				])
			: null,
	);
	const window = new BrowserWindow({
		...(visible ? bounds : { width: 1360, height: 900 }),
		minWidth: 720,
		minHeight: 480,
		titleBarStyle: "hidden",
		...(mac
			? { trafficLightPosition: { x: 14, y: 10 } }
			: {
					titleBarOverlay: {
						height: 34,
						color: "#00000000",
						symbolColor: "#182736",
					},
				}),
		backgroundColor: "#e8f2fc",
		webPreferences: {
			preload: join(root, "preload.cjs"),
			nodeIntegration: false,
			contextIsolation: true,
			sandbox: true,
		},
	});
	if (state.maximized) window.maximize();
	app.on("second-instance", () => {
		if (window.isMinimized()) window.restore();
		window.show();
		window.focus();
	});
	await window.loadURL(
		"data:text/html;charset=utf-8," +
			encodeURIComponent(
				'<meta charset="utf-8"><title>walnut</title><body style="display:grid;place-items:center;margin:0;height:100vh;background:#e8f2fc;color:#385068;font:15px system-ui;user-select:none;-webkit-app-region:drag">walnut · 正在打开论文库…',
			),
	);
	mkdirSync(library, { recursive: true });
	// The server runs in this process. Use Chromium's system proxy and PAC
	// settings without sharing cookies with the editor or buffering SSE.
	const network = session.fromPartition("walnut-services");
	const localFetch = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		const url = new URL(input instanceof Request ? input.url : input);
		if (
			!["http:", "https:"].includes(url.protocol) ||
			["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
		)
			return localFetch(input, init);
		return network.fetch(input, init);
	};
	const { serve } = await import("./app/main.js");
	const service = await serve({
		root: library,
		trash: (path) => shell.trashItem(path),
	});
	attach(window, service, library, state);
	await window.loadURL(service.url.href);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
	app.on("window-all-closed", () => app.quit());
	app
		.whenReady()
		.then(start)
		.catch((error) => {
			dialog.showErrorBox("walnut 启动失败", error.message);
			app.quit();
		});
}
