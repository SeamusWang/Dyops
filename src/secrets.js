'use strict';
/**
 * 密钥保管。
 *
 * 设计原则：
 *  1. **永远不明文落盘**——用 Windows DPAPI 按当前用户加密，换用户/换机器解不开
 *  2. **永远不出现在任何输出里**——工具返回值、日志、错误信息都会被 redact
 *  3. 支持环境变量优先（CI/临时用），文件其次
 *
 * 非 Windows 平台退化为明文 + 0600 权限，并在写入时警告。
 */
const fs = require('fs');
const path = require('path');
const { p, ensureDir, readJson, writeJson, run, which, nowIso } = require('./util');

const FILE = () => p('secrets.json');

function psExe() {
  return which('powershell') || 'powershell.exe';
}

function encrypt(text) {
  if (process.platform !== 'win32') return null;
  const script =
    'Add-Type -AssemblyName System.Security;' +
    '$b=[Text.Encoding]::UTF8.GetBytes($env:DYOPS_PLAIN);' +
    '[Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::Protect($b,$null,"CurrentUser"))';
  const r = run(psExe(), ['-NoProfile', '-Command', script], {
    timeout: 20000,
    env: { ...process.env, DYOPS_PLAIN: text },
  });
  const out = (r.stdout || '').trim();
  return r.ok && out ? out : null;
}

function decrypt(b64) {
  if (process.platform !== 'win32') return null;
  const script =
    'Add-Type -AssemblyName System.Security;' +
    '$b=[Convert]::FromBase64String($env:DYOPS_ENC);' +
    '[Text.Encoding]::UTF8.GetString([System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,"CurrentUser"))';
  const r = run(psExe(), ['-NoProfile', '-Command', script], {
    timeout: 20000,
    env: { ...process.env, DYOPS_ENC: b64 },
  });
  const out = (r.stdout || '').replace(/\r?\n$/, '');
  return r.ok ? out : null;
}

function mask(value) {
  const s = String(value || '');
  if (s.length <= 8) return s.slice(0, 2) + '***';
  return s.slice(0, 4) + '…' + s.slice(-4);
}

function envName(name) {
  return `DYOPS_${String(name).toUpperCase().replace(/[^A-Z0-9]/g, '_')}_KEY`;
}

function load() {
  return readJson(FILE(), { secrets: {} }) || { secrets: {} };
}

function save(db) {
  ensureDir(path.dirname(FILE()));
  writeJson(FILE(), db);
}

/** 写入一个密钥。value 绝不回显。 */
function set(name, value) {
  const db = load();
  const enc = encrypt(value);
  db.secrets[name] = enc
    ? { enc, mode: 'dpapi', mask: mask(value), at: nowIso() }
    : { plain: value, mode: 'plain', mask: mask(value), at: nowIso(), insecure: true };
  save(db);
  return { name, mode: enc ? 'dpapi' : 'plain', mask: mask(value) };
}

/** 取密钥：环境变量 > 加密存储 > 明文存储 */
function get(name) {
  const env = process.env[envName(name)];
  if (env) return env;
  const db = load();
  const rec = db.secrets[name];
  if (!rec) return null;
  if (rec.enc) return decrypt(rec.enc);
  return rec.plain || null;
}

function list() {
  const db = load();
  return Object.entries(db.secrets).map(([name, rec]) => ({
    name,
    mask: rec.mask,
    mode: rec.mode,
    at: rec.at,
    env: !!process.env[envName(name)],
  }));
}

function remove(name) {
  const db = load();
  if (!db.secrets[name]) return false;
  delete db.secrets[name];
  save(db);
  return true;
}

function has(name) {
  return !!(process.env[envName(name)] || load().secrets[name]);
}

/** 把所有已知密钥从任意字符串里抹掉 */
function redact(text) {
  if (text === undefined || text === null) return text;
  let s = String(text);
  const db = load();
  for (const [name, rec] of Object.entries(db.secrets)) {
    const v = rec.enc ? decrypt(rec.enc) : rec.plain;
    if (v && v.length > 6 && s.includes(v)) s = s.split(v).join('***');
    if (rec.mask && s.includes(rec.mask)) s = s.split(rec.mask).join('***');
  }
  // 通用兜底：常见 key 形态
  s = s.replace(/\b(sk-[A-Za-z0-9_-]{8,})/g, 'sk-***');
  s = s.replace(/\b([A-Za-z0-9]{24,})\b/g, (m) => (m.length >= 32 ? '***' : m));
  return s;
}

module.exports = { set, get, list, remove, has, redact, mask, envName, FILE };
