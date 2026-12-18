/** Keep one import identity across address changes inside an already mounted view. */
const modules = new Map<string, Promise<unknown>>();

export function cachedImport<T>(key: string, load: () => Promise<T>): Promise<T> {
  let module = modules.get(key) as Promise<T> | undefined;
  if (!module) { module = load(); modules.set(key, module); }
  return module;
}
