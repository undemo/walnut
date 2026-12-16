const { contextBridge, ipcRenderer, webFrame } = require("electron");

if (location.protocol === "http:" && process.isMainFrame) {
	webFrame.setVisualZoomLevelLimits(1, 1);
	window.addEventListener("keydown", (event) => {
		if (
			(event.metaKey || event.ctrlKey) &&
			["+", "=", "-", "0"].includes(event.key)
		)
			event.preventDefault();
	});
	contextBridge.exposeInMainWorld("walnut", {
		platform: process.platform,
		library: ipcRenderer.sendSync("library"),
		reveal: (id) => ipcRenderer.invoke("reveal", id),
		chooseLibrary: () => ipcRenderer.invoke("choose-library"),
		titleColor: (symbol) => ipcRenderer.send("title-color", symbol),
		edit: (command) => ipcRenderer.send("edit", command),
	});
}
