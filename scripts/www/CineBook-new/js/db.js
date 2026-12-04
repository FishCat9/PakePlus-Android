/* CineBook 本地数据层：只使用 IndexedDB，不上传任何数据。 */
(function () {
  "use strict";

  const DB_NAME = "cinebook-db";
  const DB_VERSION = 4;
  const STORES = {
    entries: "entries",
    subcategories: "subcategories",
    tags: "tags",
    assets: "assets",
    images: "assets",
    thumbs: "thumbs",
    excerpts: "excerpts",
    skim: "skim",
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
        if (!db.objectStoreNames.contains(STORES.tags)) {
          const tags = db.createObjectStore(STORES.tags, { keyPath: "id" });
          tags.createIndex("name", "name", { unique: false });
        }
        if (!db.objectStoreNames.contains(STORES.assets)) {
          db.createObjectStore(STORES.assets, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORES.thumbs)) {
          db.createObjectStore(STORES.thumbs, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORES.excerpts)) {
          const excerpts = db.createObjectStore(STORES.excerpts, { keyPath: "id" });
          excerpts.createIndex("entryId", "entryId", { unique: false });
        }
        if (!db.objectStoreNames.contains(STORES.skim)) {
          db.createObjectStore(STORES.skim, { keyPath: "id" });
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

  function isThumbForImage(thumb, imageId, thumbIds) {
    if (!thumb) return false;
    if (thumbIds.has(thumb.id)) return true;
    return [thumb.imageId, thumb.imageID, thumb.assetId, thumb.parentImageId, thumb.sourceId, thumb.ownerId, thumb.forImageId].includes(imageId);
  }

  async function getThumbsForImage(imageId, thumbIds = []) {
    const db = await openDB();
    const tx = db.transaction(STORES.thumbs, "readonly");
    const thumbs = await requestToPromise(tx.objectStore(STORES.thumbs).getAll());
    await txDone(tx);
    const ids = new Set((thumbIds || []).filter(Boolean));
    return thumbs.filter((thumb) => isThumbForImage(thumb, imageId, ids));
  }

  async function deleteImageBundle(imageId, thumbIds = []) {
    const db = await openDB();
    const tx = db.transaction([STORES.assets, STORES.thumbs], "readwrite");
    const thumbStore = tx.objectStore(STORES.thumbs);
    const thumbs = await requestToPromise(thumbStore.getAll());
    const ids = new Set((thumbIds || []).filter(Boolean));
    thumbs.filter((thumb) => isThumbForImage(thumb, imageId, ids)).forEach((thumb) => thumbStore.delete(thumb.id));
    ids.forEach((id) => thumbStore.delete(id));
    tx.objectStore(STORES.assets).delete(imageId);
    await txDone(tx);
  }

  async function deleteAssets(ids) {
    const uniqueIds = Array.from(new Set((ids || []).filter(Boolean)));
    if (!uniqueIds.length) return;
    for (const id of uniqueIds) {
      const asset = await get(STORES.assets, id);
      if (asset && Number(asset.refCount || 0) > 0) continue;
      await deleteImageBundle(id);
    }
  }

  async function replaceAllData({ entries = [], subcategories = [], tags = [], assets = [], thumbs = [], excerpts = [], skim = [] }) {
    const db = await openDB();
    const tx = db.transaction([STORES.entries, STORES.subcategories, STORES.tags, STORES.assets, STORES.thumbs, STORES.excerpts, STORES.skim], "readwrite");
    tx.objectStore(STORES.entries).clear();
    tx.objectStore(STORES.subcategories).clear();
    tx.objectStore(STORES.tags).clear();
    tx.objectStore(STORES.assets).clear();
    tx.objectStore(STORES.thumbs).clear();
    tx.objectStore(STORES.excerpts).clear();
    tx.objectStore(STORES.skim).clear();
    entries.forEach((item) => tx.objectStore(STORES.entries).put(item));
    subcategories.forEach((item) => tx.objectStore(STORES.subcategories).put(item));
    tags.forEach((item) => tx.objectStore(STORES.tags).put(item));
    assets.forEach((item) => tx.objectStore(STORES.assets).put(item));
    thumbs.forEach((item) => tx.objectStore(STORES.thumbs).put(item));
    excerpts.forEach((item) => tx.objectStore(STORES.excerpts).put(item));
    skim.forEach((item) => tx.objectStore(STORES.skim).put(item));
    await txDone(tx);
  }

  async function clearContent() {
    const db = await openDB();
    const tx = db.transaction([STORES.entries, STORES.subcategories, STORES.tags, STORES.assets, STORES.thumbs, STORES.excerpts, STORES.skim], "readwrite");
    tx.objectStore(STORES.entries).clear();
    tx.objectStore(STORES.subcategories).clear();
    tx.objectStore(STORES.tags).clear();
    tx.objectStore(STORES.assets).clear();
    tx.objectStore(STORES.thumbs).clear();
    tx.objectStore(STORES.excerpts).clear();
    tx.objectStore(STORES.skim).clear();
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
    getThumbsForImage,
    deleteImageBundle,
    deleteAssets,
    replaceAllData,
    clearContent
  };
})();
