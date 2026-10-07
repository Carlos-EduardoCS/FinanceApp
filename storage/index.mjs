import { StorageUnavailableError, storageOperation } from './errors.mjs';

/** No local-file fallback is allowed on Vercel or after selecting a cloud database. */
export function createProfileStore({ dataDir, databaseURL = process.env.DATABASE_URL || process.env.POSTGRES_URL || '', cloud = process.env.VERCEL === '1' }) {
  let instance;
  let initializing;
  let closed = false;
  async function getStore() {
    if (closed) throw new StorageUnavailableError();
    if (instance) return instance;
    if (!initializing) {
      initializing = storageOperation(async () => {
        if (databaseURL) {
          const { createNeonStore } = await import('./neon.mjs');
          instance = createNeonStore(databaseURL);
        } else {
          if (cloud) throw new StorageUnavailableError();
          const { createSQLiteStore } = await import('./sqlite.mjs');
          instance = createSQLiteStore(dataDir);
        }
        if (closed) { instance.close(); throw new StorageUnavailableError(); }
        return instance;
      }).finally(() => { initializing = null; });
    }
    return initializing;
  }
  const execute = (method, ...args) => storageOperation(async () => (await getStore())[method](...args));
  return {
    health: () => execute('health'),
    getByToken: hash => execute('getByToken', hash),
    getByUser: userId => execute('getByUser', userId),
    insert: (profile, hash) => execute('insert', profile, hash),
    insertForUser: (profile, userId) => execute('insertForUser', profile, userId),
    update: (profile, hash, revision) => execute('update', profile, hash, revision),
    updateForUser: (profile, userId, revision) => execute('updateForUser', profile, userId, revision),
    claimForUser: (hash, userId) => execute('claimForUser', hash, userId),
    close() { closed = true; instance?.close(); },
  };
}
