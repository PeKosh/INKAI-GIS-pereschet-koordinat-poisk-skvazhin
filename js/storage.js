// Где лежит база: на компьютере — в папке программы (через server.mjs), на телефоне — в памяти приложения.
// Компьютер: read(), merge(), update(), settings() возвращают { base, report }; менять базу можно после unlock(пароль).
// Телефон — справочник: read(), replace() — заменить базу файлом с компьютера, wipe() — удалить.
import { checkBase, emptyBase } from './base.js';

function folderStore() {
  let revision = '';
  let current = null;
  let token = ''; // пропуск после верного пароля; живёт, пока открыто окно

  async function send(path, body) {
    let response;
    try {
      response = await fetch(path, body && { method: 'POST', headers: { 'X-Access': token }, body: JSON.stringify(body) });
    } catch {
      throw new Error('Программа остановлена. Закройте это окно и запустите её снова.');
    }
    if (response.status === 204) return null;
    const result = await response.json();
    if (result.locked && !response.ok) token = '';
    if (!response.ok) throw new Error(result.error);
    return result;
  }
  async function call(path, body) {
    const result = await send(path, body);
    if (!result) return { base: current };
    ({ base: current, revision } = result);
    return result;
  }

  // Постоянное соединение сообщает программе, что окно открыто; без окон она завершается сама.
  const id = crypto.randomUUID();
  let link = new EventSource(`api/window?window=${id}`);
  addEventListener('pagehide', () => {
    navigator.sendBeacon(`api/closed?window=${id}`);
    link.close();
  });
  addEventListener('pageshow', (event) => {
    if (event.persisted) link = new EventSource(`api/window?window=${id}`);
  });

  return {
    phone: false,
    read: () => call(`api/base?revision=${encodeURIComponent(revision)}`),
    merge: (data) => call('api/merge', data),
    update: (updates) => call('api/update', { updates }),
    settings: (settings) => call('api/settings', settings),
    unlocked: () => token !== '',
    unlock: async (password) => ({ token } = await send('api/unlock', { password })),
    lock: async () => {
      await send('api/lock', {}).catch(() => {});
      token = '';
    },
  };
}

/** Память телефона: IndexedDB вмещает всю базу, в отличие от localStorage. */
function phoneStore() {
  const TABLE = 'база';
  const KEY = 'текущая';
  const database = new Promise((resolve, reject) => {
    const request = indexedDB.open('координаты-скважин', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(TABLE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('Телефон не разрешает приложению хранить данные. Отключите режим инкогнито.'));
  });

  /** Читает базу и, если задано действие, меняет её в одной операции: база не останется записанной наполовину. */
  async function run(action) {
    const db = await database;
    return new Promise((resolve, reject) => {
      const operation = db.transaction(TABLE, action ? 'readwrite' : 'readonly');
      const table = operation.objectStore(TABLE);
      const request = table.get(KEY);
      let result;
      let failure;
      request.onsuccess = () => {
        try {
          const base = request.result ? checkBase(request.result) : emptyBase();
          result = action ? action(base) : { base };
          if (action) table.put(result.base, KEY);
        } catch (error) {
          failure = error;
          operation.abort();
        }
      };
      operation.oncomplete = () => resolve(result);
      operation.onabort = () => reject(failure ?? new Error('Не удалось сохранить базу: на телефоне не хватает места.'));
    });
  }
  const change = async (action) => {
    const result = await run(action);
    navigator.storage?.persist?.();
    return result;
  };

  return {
    phone: true,
    read: () => run(),
    replace: (next) => change(() => ({ base: checkBase(next) })),
    wipe: () => change(() => ({ base: emptyBase() })),
  };
}

export const openStorage = () => (document.documentElement.dataset.store === 'folder' ? folderStore() : phoneStore());
