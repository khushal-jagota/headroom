/** Keep one import identity across address changes inside an already mounted view. */
const modules = new Map<string, Promise<unknown>>();
const settledModules = new Set<string>();

export function cachedImport<T>(key: string, load: () => Promise<T>): Promise<T> {
  let module = modules.get(key) as Promise<T> | undefined;
  if (!module) {
    module = load();
    modules.set(key, module);
    void module.then(() => settledModules.add(key), () => undefined);
  }
  return module;
}

/** Whether the import under this key has finished, so a page can draw from it at once. */
export function importSettled(key: string): boolean {
  return settledModules.has(key);
}
