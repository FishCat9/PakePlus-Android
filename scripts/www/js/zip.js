/* 无依赖 ZIP 读写：导出使用 STORE 方式，导入同时兼容 STORE/DEFLATE。 */
(function () {
  "use strict";

  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8");
  const crcTable = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  async function toBytes(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (typeof Blob !== "undefined" && data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
    return encoder.encode(String(data ?? ""));
  }

  function writeU16(target, offset, value) {
    if (target instanceof DataView) {
      target.setUint16(offset, value & 0xffff, true);
      return;
    }
    target[offset] = value & 0xff;
    target[offset + 1] = (value >>> 8) & 0xff;
  }

  function writeU32(target, offset, value) {
    if (target instanceof DataView) {
      target.setUint32(offset, value >>> 0, true);
      return;
    }
    target[offset] = value & 0xff;
    target[offset + 1] = (value >>> 8) & 0xff;
    target[offset + 2] = (value >>> 16) & 0xff;
    target[offset + 3] = (value >>> 24) & 0xff;
  }

  function readU16(view, offset) { return view.getUint16(offset, true); }
  function readU32(view, offset) { return view.getUint32(offset, true); }

  function dosDateTime(date) {
    const d = date instanceof Date ? date : new Date();
    const year = Math.max(1980, d.getFullYear());
    return {
      date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
      time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2)
    };
  }

  function makeLocalHeader(nameBytes, size, crc, stamp) {
    const header = new Uint8Array(30 + nameBytes.length);
    const view = new DataView(header.buffer);
    writeU32(view, 0, 0x04034b50);
    writeU16(view, 4, 20);
    writeU16(view, 6, 0x0800);
    writeU16(view, 8, 0);
    writeU16(view, 10, stamp.time);
    writeU16(view, 12, stamp.date);
    writeU32(view, 14, crc);
    writeU32(view, 18, size);
    writeU32(view, 22, size);
    writeU16(view, 26, nameBytes.length);
    writeU16(view, 28, 0);
    header.set(nameBytes, 30);
    return header;
  }

  function makeCentralHeader(nameBytes, size, crc, stamp, offset) {
    const header = new Uint8Array(46 + nameBytes.length);
    const view = new DataView(header.buffer);
    writeU32(view, 0, 0x02014b50);
    writeU16(view, 4, 20);
    writeU16(view, 6, 20);
    writeU16(view, 8, 0x0800);
    writeU16(view, 10, 0);
    writeU16(view, 12, stamp.time);
    writeU16(view, 14, stamp.date);
    writeU32(view, 16, crc);
    writeU32(view, 20, size);
    writeU32(view, 24, size);
    writeU16(view, 28, nameBytes.length);
    writeU16(view, 30, 0);
    writeU16(view, 32, 0);
    writeU16(view, 34, 0);
    writeU16(view, 36, 0);
    writeU32(view, 38, 0);
    writeU32(view, 42, offset);
    header.set(nameBytes, 46);
    return header;
  }

  function makeEndRecord(count, centralSize, centralOffset) {
    const end = new Uint8Array(22);
    const view = new DataView(end.buffer);
    writeU32(view, 0, 0x06054b50);
    writeU16(view, 4, 0);
    writeU16(view, 6, 0);
    writeU16(view, 8, count);
    writeU16(view, 10, count);
    writeU32(view, 12, centralSize);
    writeU32(view, 16, centralOffset);
    writeU16(view, 20, 0);
    return end;
  }

  async function createZip(files, date = new Date()) {
    const stamp = dosDateTime(date);
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    let centralSize = 0;

    for (const file of files) {
      const name = String(file.name || "file").replace(/\\/g, "/").replace(/^\/+/, "");
      const nameBytes = encoder.encode(name);
      const dataBytes = await toBytes(file.data);
      const crc = crc32(dataBytes);
      const localHeader = makeLocalHeader(nameBytes, dataBytes.length, crc, stamp);
      localParts.push(localHeader, dataBytes);
      const centralHeader = makeCentralHeader(nameBytes, dataBytes.length, crc, stamp, offset);
      centralParts.push(centralHeader);
      offset += localHeader.length + dataBytes.length;
      centralSize += centralHeader.length;
    }

    const end = makeEndRecord(files.length, centralSize, offset);
    return new Blob([...localParts, ...centralParts, end], { type: "application/zip" });
  }

  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("浏览器不支持解压 ZIP 中的 DEFLATE 文件");
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function readZip(blob) {
    const buffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    let eocd = -1;
    const min = Math.max(0, bytes.length - 22 - 65535);
    for (let i = bytes.length - 22; i >= min; i -= 1) {
      if (readU32(view, i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error("不是有效的 ZIP 备份文件");

    const count = readU16(view, eocd + 10);
    const centralOffset = readU32(view, eocd + 16);
    if (centralOffset + 46 > bytes.length) throw new Error("ZIP 目录损坏");

    const entries = [];
    let cursor = centralOffset;
    for (let index = 0; index < count; index += 1) {
      if (cursor + 46 > bytes.length || readU32(view, cursor) !== 0x02014b50) {
        throw new Error("ZIP 目录损坏");
      }
      const method = readU16(view, cursor + 10);
      const compressedSize = readU32(view, cursor + 20);
      const uncompressedSize = readU32(view, cursor + 24);
      const nameLength = readU16(view, cursor + 28);
      const extraLength = readU16(view, cursor + 30);
      const commentLength = readU16(view, cursor + 32);
      const localOffset = readU32(view, cursor + 42);
      const nameStart = cursor + 46;
      const name = decoder.decode(bytes.slice(nameStart, nameStart + nameLength)).replace(/\\/g, "/");
      cursor = nameStart + nameLength + extraLength + commentLength;

      if (localOffset + 30 > bytes.length || readU32(view, localOffset) !== 0x04034b50) {
        throw new Error("ZIP 文件条目损坏");
      }
      const localNameLength = readU16(view, localOffset + 26);
      const localExtraLength = readU16(view, localOffset + 28);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const dataEnd = dataStart + compressedSize;
      if (dataEnd > bytes.length) throw new Error("ZIP 文件内容不完整");

      const compressed = bytes.slice(dataStart, dataEnd);
      let data = compressed;
      if (method === 8) data = await inflateRaw(compressed);
      else if (method !== 0) throw new Error(`暂不支持 ZIP 压缩方式 ${method}`);

      entries.push({
        name,
        method,
        compressedSize,
        uncompressedSize,
        data
      });
    }

    const map = new Map();
    entries.forEach((entry) => map.set(entry.name, entry));
    return { entries, map };
  }

  window.Zip = { createZip, readZip, crc32 };
})();

