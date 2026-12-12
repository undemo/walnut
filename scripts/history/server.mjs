import { serve } from "../../packages/server/src/index.ts";

const service = await serve(process.argv[2], 0, "127.0.0.1", undefined, 500);
console.log(service.url.href);
process.once("SIGTERM", service.close);
process.once("SIGINT", service.close);
