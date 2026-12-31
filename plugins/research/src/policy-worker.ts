//! Fixed, credential-free sandbox entrypoint; never publish this from a repair.
import { readFileSync } from "node:fs";
import { extract } from "./extraction.js";

process.stdout.write(JSON.stringify(extract(JSON.parse(readFileSync(0, "utf8")))));
