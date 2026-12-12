import { pathToFileURL } from "node:url";
import path from "node:path";

const stub = pathToFileURL(path.join(path.dirname(new URL(import.meta.url).pathname), "typebox-stub.mjs")).href;

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "typebox") return { url: stub, shortCircuit: true };
  return nextResolve(specifier, context);
}
