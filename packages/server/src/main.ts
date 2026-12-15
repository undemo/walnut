#!/usr/bin/env node
import { serve } from "./index.ts";

const root = process.argv[2];
if (!root) throw new Error("用法: leaf-server <项目或项目库目录>");
const service = await serve(
	root,
	Number(process.env.LEAF_PORT ?? 0),
	process.env.LEAF_HOST ?? "127.0.0.1",
);
console.log(service.url.href);
process.once("SIGTERM", service.close);
process.once("SIGINT", service.close);
