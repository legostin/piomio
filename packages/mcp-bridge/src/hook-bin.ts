#!/usr/bin/env node
// piomio-hook <event> (hook.ts): reads the hook's JSON from stdin, prints the hub's answer, always exits 0.
import { hookMain } from "./hook.ts";

await hookMain(process.argv[2] ?? "");
