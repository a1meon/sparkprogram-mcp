// Short-lived metadata for one authenticated connection. A new account, space
// or login creates a new API object, so entries can never cross accounts.
// Never store tickets, credentials, signed URLs, canvas data or task states.
const stores = new WeakMap();
const limit = 48;
const storeOf = (api) => {
  let store = stores.get(api);
  if (!store) stores.set(api, (store = { items: new Map(), hits: 0 }));
  return store;
};

// Values are shared between callers. Treat them as read-only.
export async function cached(api, key, ttl, load, { fresh = false } = {}) {
  const store = storeOf(api);
  const hit = store.items.get(key);
  if (hit && !fresh) {
    if (hit.pending) return hit.pending;
    if (hit.expires > Date.now()) {
      // A request normally notices a changed login. A cache hit must as well.
      await api.verify?.();
      store.hits++;
      return hit.value;
    }
  }
  const entry = { expires: 0 };
  entry.pending = load().then(
    (value) => {
      if (store.items.get(key) === entry) Object.assign(entry, { value, pending: null, expires: Date.now() + ttl });
      return value;
    },
    (error) => {
      if (store.items.get(key) === entry) store.items.delete(key);
      throw error;
    },
  );
  store.items.delete(key);
  store.items.set(key, entry);
  if (store.items.size > limit) store.items.delete(store.items.keys().next().value);
  return entry.pending;
}
export function invalidate(api, ...prefixes) {
  const items = stores.get(api)?.items;
  for (const key of items?.keys() ?? []) if (prefixes.some((p) => key.startsWith(p))) items.delete(key);
}
// Repeat a read-only lookup once when it failed on cached data, for example
// because a label or session was added on the website a moment ago.
export async function withFresh(api, lookup) {
  const before = storeOf(api).hits;
  try {
    return await lookup(false);
  } catch (error) {
    if (storeOf(api).hits === before || error?.code) throw error;
    return lookup(true);
  }
}
export function remember(map, key, value, max) {
  map.delete(key);
  map.set(key, value);
  if (map.size > max) map.delete(map.keys().next().value);
}
