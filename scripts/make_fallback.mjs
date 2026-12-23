// Runs at deploy time (see netlify.toml): expands public/data/store.sqlite.gz into the two
// fallback files the page can use when a host does not serve .gz files as-is.
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const gz = readFileSync("public/data/store.sqlite.gz");
writeFileSync("public/data/store.sqlite", gunzipSync(gz));
writeFileSync("public/data/store.json", JSON.stringify({ format: "sqlite+gzip+base64", b64: gz.toString("base64") }));
console.log(`store.sqlite.gz: ${gz.length} bytes -> store.sqlite and store.json written`);
