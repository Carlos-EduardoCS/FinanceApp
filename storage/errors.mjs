export class StorageUnavailableError extends Error {
  constructor() {
    super('Não foi possível acessar seus dados agora. Tente novamente em instantes.');
    this.name = 'StorageUnavailableError';
  }
}

export async function storageOperation(operation) {
  try { return await operation(); }
  catch { throw new StorageUnavailableError(); }
}
