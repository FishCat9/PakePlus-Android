/* CineBook 本地数据层：只使用 IndexedDB，不上传任何数据。 */
(function () {
  "use strict";

  const DB_NAME = "cinebook-db";
  const DB_VERSION = 1;
  const STORES = {
    entries: "entries",
    subcategories: "subcategories",
    assets: "assets",
    meta: "meta"
  };

  let dbPromise = null;

  function requestToPromise(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("IndexedDB 请求失败"));
    });
  }

  function txDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("IndexedDB 事务失败"));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB 事务已中止"));
    });
  }

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) {
        reject(new Error("当前浏览器不支持 IndexedDB"));
        return;
      }
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORES.entries)) {
          const entries = db.createObjectStore(STORES.entries, { keyPath: "id" });
          entries.createIndex("category", "category", { unique: false });
          entries.createIndex("updatedAt", "updatedAt", { unique: false });
        }
        if (!db.objectStoreNames.contains(STORES.subcategories)) {
          const subcategories = db.createObjectStore(STORES.subcategories, { keyPath: "id" });
          subcategories.createIndex("category", "category", { unique: false });
        }
        if (!db.objectStoreNames.contains(STORES.assets)) {
          db.createObjectStore(STORES.assets, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORES.meta)) {
          db.createObjectStore(STORES.meta, { keyPath: "key" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("无法打开本地数据库"));
      request.onblocked = () => reject(new Error("数据库升级被其他标签页阻塞，请关闭其他 CineBook 页面后重试"));
    });
    return dbPromise;
  }

  async function getAll(storeName) {
    const db = await openDB();
    const tx = db.transaction(storeName, "readonly");
    const result = await requestToPromise(tx.objectStore(storeName).getAll());
    await txDone(tx);
    return result;
  }

  async function get(storeName, key) {
    const db = await openDB();
    const tx = db.transaction(storeName, "readonly");
    const result = await requestToPromise(tx.objectStore(storeName).get(key));
    await txDone(tx);
    return result;
  }

  async function put(storeName, value) {
    const db = await openDB();
    const tx = db.transaction(storeName, "readwrite");
    const result = await requestToPromise(tx.objectStore(storeName).put(value));
    await txDone(tx);
    return result;
  }

  async function putMany(storeName, values) {
    if (!values.length) return;
    const db = await openDB();
    const tx = db.transaction(storeName, "readwrite");
    const store = tx.objectStore(storeName);
    values.forEach((value) => store.put(value));
    await txDone(tx);
  }

  async function remove(storeName, key) {
    const db = await openDB();
    const tx = db.transaction(storeName, "readwrite");
    await requestToPromise(tx.objectStore(storeName).delete(key));
    await txDone(tx);
  }

  async function clear(storeName) {
    const db = await openDB();
    const tx = db.transaction(storeName, "readwrite");
    await requestToPromise(tx.objectStore(storeName).clear());
    await txDone(tx);
  }

  async function count(storeName) {
    const db = await openDB();
    const tx = db.transaction(storeName, "readonly");
    const result = await requestToPromise(tx.objectStore(storeName).count());
    await txDone(tx);
    return result;
  }

  async function getMeta(key, fallback) {
    const record = await get(STORES.meta, key);
    return record ? record.value : fallback;
  }

  async function setMeta(key, value) {
    return put(STORES.meta, { key, value, updatedAt: new Date().toISOString() });
  }

  async function deleteAssets(ids) {
    const uniqueIds = Array.from(new Set((ids || []).filter(Boolean)));
    if (!uniqueIds.length) return;
    const db = await openDB();
    const tx = db.transaction(STORES.assets, "readwrite");
    const store = tx.objectStore(STORES.assets);
    uniqueIds.forEach((id) => store.delete(id));
    await txDone(tx);
  }

  async function replaceAllData({ entries = [], subcategories = [], assets = [] }) {
    const db = await openDB();
    const tx = db.transaction([STORES.entries, STORES.subcategories, STORES.assets], "readwrite");
    tx.objectStore(STORES.entries).clear();
    tx.objectStore(STORES.subcategories).clear();
    tx.objectStore(STORES.assets).clear();
    entries.forEach((item) => tx.objectStore(STORES.entries).put(item));
    subcategories.forEach((item) => tx.objectStore(STORES.subcategories).put(item));
    assets.forEach((item) => tx.objectStore(STORES.assets).put(item));
    await txDone(tx);
  }

  async function clearContent() {
    const db = await openDB();
    const tx = db.transaction([STORES.entries, STORES.subcategories, STORES.assets], "readwrite");
    tx.objectStore(STORES.entries).clear();
    tx.objectStore(STORES.subcategories).clear();
    tx.objectStore(STORES.assets).clear();
    await txDone(tx);
  }

  window.DB = {
    STORES,
    openDB,
    getAll,
    get,
    put,
    putMany,
    remove,
    clear,
    count,
    getMeta,
    setMeta,
    deleteAssets,
    replaceAllData,
    clearContent
  };
})();
