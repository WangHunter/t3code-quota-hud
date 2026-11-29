/**
 * Minimal zero-dependency Protobuf wire decoder for read-only inspection
 * of Antigravity conversation SQLite blobs (gen_metadata / steps).
 */

const textDecoder = new TextDecoder('utf-8', { fatal: false });

export function parseProtoAll(buf, tolerant = false) {
  const fields = [];
  if (!buf || typeof buf.length !== 'number' || buf.length === 0) return fields;
  let i = 0;
  const n = buf.length;
  while (i < n) {
    let tag = 0;
    let shift = 0;
    while (i < n) {
      const b = buf[i++];
      tag |= (b & 0x7f) << shift;
      if (!(b & 0x80)) break;
      shift += 7;
      if (shift > 35) return fields;
    }
    const fn = tag >>> 3;
    const wt = tag & 7;
    if (fn <= 0 || fn > 10000) break;

    if (wt === 0) {
      let val = 0;
      let mult = 1;
      while (i < n) {
        const b = buf[i++];
        val += (b & 0x7f) * mult;
        if (!(b & 0x80)) break;
        mult *= 128;
        if (mult > 2 ** 64) return fields;
      }
      fields.push({ f: fn, w: 0, v: val });
    } else if (wt === 2) {
      let len = 0;
      let s = 0;
      while (i < n) {
        const b = buf[i++];
        len |= (b & 0x7f) << s;
        if (!(b & 0x80)) break;
        s += 7;
        if (s > 35) return fields;
      }
      if (len < 0 || i + len > n) {
        if (tolerant && i < n) {
          fields.push({ f: fn, w: 2, buf: buf.subarray(i), partial: true });
        }
        break;
      }
      fields.push({ f: fn, w: 2, buf: buf.subarray(i, i + len) });
      i += len;
    } else if (wt === 1) {
      if (i + 8 > n) break;
      fields.push({ f: fn, w: 1, buf: buf.subarray(i, i + 8) });
      i += 8;
    } else if (wt === 5) {
      if (i + 4 > n) break;
      fields.push({ f: fn, w: 5, buf: buf.subarray(i, i + 4) });
      i += 4;
    } else {
      break;
    }
  }
  return fields;
}

export function parseProtoMap(buf) {
  const out = new Map();
  for (const fld of parseProtoAll(buf, false)) {
    out.set(fld.f, fld.w === 0 ? fld.v : fld.buf);
  }
  return out;
}

export function decodeUtf8(buf) {
  if (!(buf instanceof Uint8Array)) return '';
  return textDecoder.decode(buf);
}

export function getProtoField(fields, fieldNum) {
  if (!Array.isArray(fields)) return null;
  for (let i = fields.length - 1; i >= 0; i--) {
    if (fields[i]?.f === fieldNum) return fields[i];
  }
  return null;
}

export function getProtoAllFields(fields, fieldNum) {
  if (!Array.isArray(fields)) return [];
  return fields.filter((fld) => fld?.f === fieldNum);
}

export function protoFieldToStr(field) {
  if (!field || !(field.buf instanceof Uint8Array)) return '';
  return textDecoder.decode(field.buf);
}

export function parsePackedVarints(buf) {
  const out = [];
  if (!(buf instanceof Uint8Array) || buf.length === 0) return out;
  let i = 0;
  const n = buf.length;
  while (i < n) {
    let val = 0;
    let mult = 1;
    while (i < n) {
      const b = buf[i++];
      val += (b & 0x7f) * mult;
      if (!(b & 0x80)) break;
      mult *= 128;
      if (mult > 2 ** 64) return out;
    }
    out.push(val);
  }
  return out;
}

export function parseGenMetadataRow(row) {
  const top = parseProtoMap(row?.data);
  const chatRaw = top.get(1);
  const chat = chatRaw instanceof Uint8Array ? parseProtoMap(chatRaw) : new Map();
  const usageRaw = chat.get(4);
  const usage = usageRaw instanceof Uint8Array ? parseProtoMap(usageRaw) : new Map();
  const chatStartRaw = chat.get(9);
  const chatStart = chatStartRaw instanceof Uint8Array ? parseProtoMap(chatStartRaw) : new Map();
  const ctxWinRaw = chatStart.get(10);
  const ctxWin = ctxWinRaw instanceof Uint8Array ? parseProtoMap(ctxWinRaw) : new Map();
  const ttftRaw = chat.get(11);
  const ttftMap = ttftRaw instanceof Uint8Array ? parseProtoMap(ttftRaw) : new Map();
  const streamRaw = chat.get(12);
  const streamMap = streamRaw instanceof Uint8Array ? parseProtoMap(streamRaw) : new Map();

  const inTok = Number(usage.get(2) || 0);
  const outTok = Number(usage.get(3) || 0);
  const cacheRead = Number(usage.get(5) || 0);
  const apiProvider = Number(usage.get(6) || 0);
  const thinkTok = Number(usage.get(9) || 0);
  const respTok = Number(usage.get(10) || 0);
  const estCtx = Number(ctxWin.get(1) || 0);
  const maxCtx = Number(ctxWin.get(4) || 0);
  const slug = decodeUtf8(chat.get(19));

  const ttftSec = Number(ttftMap.get(1) || 0) + Number(ttftMap.get(2) || 0) / 1e9;
  const streamSec = Number(streamMap.get(1) || 0) + Number(streamMap.get(2) || 0) / 1e9;
  const thinkUnreported =
    !usage.has(9) && thinkTok === 0 && (apiProvider === 26 || /^claude-/i.test(slug));

  return {
    idx: Number(row?.idx ?? 0),
    inTok,
    outTok,
    cacheRead,
    ctx: inTok + cacheRead,
    estCtx,
    maxCtx,
    thinkTok,
    respTok,
    thinkUnreported,
    modelSlug: slug,
    ttftSec: Number.isFinite(ttftSec) && ttftSec >= 0 ? ttftSec : 0,
    streamSec: Number.isFinite(streamSec) && streamSec >= 0 ? streamSec : 0,
    totalSec:
      (Number.isFinite(ttftSec) && ttftSec >= 0 ? ttftSec : 0) +
      (Number.isFinite(streamSec) && streamSec >= 0 ? streamSec : 0)
  };
}
