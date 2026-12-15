/** JSON requests scoped to the launch token. */
export class HttpClient {
	readonly home: URL;
	private readonly prefix: string;
	constructor(address: URL, prefix: string) {
		this.home = new URL("/", address);
		this.home.searchParams.set(
			"token",
			address.searchParams.get("token") ?? "",
		);
		this.prefix = prefix;
	}
	protected url(path: string) {
		const url = new URL(this.home);
		url.pathname = this.prefix + path;
		return url;
	}
	protected async request(path: string, init: RequestInit) {
		const response = await fetch(this.url(path), init);
		if (!response.ok) throw new Error(await response.text());
		return response.json();
	}
}
