import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { chromium } from "playwright-core";

let browser;
const server = createServer(async (req, res) => {
	try {
		if (req.url === "/launch" && !browser) {
			browser = await chromium.launchServer({
				executablePath: "/usr/bin/chromium",
				args: ["--no-sandbox"],
				host: "127.0.0.1",
			});
			res.end(browser.wsEndpoint());
		} else if (req.url === "/close") {
			await browser?.close();
			browser = undefined;
			res.end();
		} else {
			res.writeHead(404).end();
		}
	} catch (err) {
		res.writeHead(500).end(String(err));
	}
});
server.listen(0, "127.0.0.1", () =>
	writeFile(process.argv[2], String(server.address().port)),
);
