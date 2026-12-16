interface Window {
	walnut?: {
		platform: string;
		library: string;
		chooseLibrary(): Promise<void>;
		reveal(id: string): Promise<void>;
		titleColor(symbol: string): void;
		edit(command: "cut" | "copy" | "paste"): void;
	};
}
