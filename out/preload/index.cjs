let electron = require("electron");
// src/preload/index.ts
electron.contextBridge.exposeInMainWorld("modelDock", {
	getSnapshot: () => electron.ipcRenderer.invoke("modelDock:getSnapshot"),
	testProvider: (draft) => electron.ipcRenderer.invoke("modelDock:testProvider", draft),
	saveProvider: (draft, selectedModels) => electron.ipcRenderer.invoke("modelDock:saveProvider", draft, selectedModels),
	refreshProvider: (id) => electron.ipcRenderer.invoke("modelDock:refreshProvider", id),
	removeProvider: (id) => electron.ipcRenderer.invoke("modelDock:removeProvider", id),
	removeModel: (providerId, modelId) => electron.ipcRenderer.invoke("modelDock:removeModel", providerId, modelId),
	applySlots: (nextSlots) => electron.ipcRenderer.invoke("modelDock:applySlots", nextSlots),
	openClaude: () => electron.ipcRenderer.invoke("modelDock:openClaude"),
	restoreOfficial: () => electron.ipcRenderer.invoke("modelDock:restoreOfficial"),
	onSnapshot: (listener) => {
		const handler = (_event, snapshot) => listener(snapshot);
		electron.ipcRenderer.on("modelDock:snapshot", handler);
		return () => electron.ipcRenderer.removeListener("modelDock:snapshot", handler);
	},
	onToast: (listener) => {
		const handler = (_event, toast) => listener(toast);
		electron.ipcRenderer.on("modelDock:toast", handler);
		return () => electron.ipcRenderer.removeListener("modelDock:toast", handler);
	}
});
