import crypto from 'node:crypto';
import { config } from '../config.js';

/**
 * 上游 provider API Key 的静态加密（AES-256-GCM）。
 * 明文绝不留库：DB 里只存 `iv:tag:ciphertext`（hex）。
 * 主密钥来自 GATEWAY_MASTER_KEY（32 字节 hex）；mock 路由不需要密钥。
 */

function getKey() {
  const k = config.gateway.masterKey;
  if (!k) throw new Error('GATEWAY_MASTER_KEY 未配置');
  const buf = Buffer.from(k, 'hex');
  if (buf.length !== 32) throw new Error('GATEWAY_MASTER_KEY 必须是 32 字节 hex（openssl rand -hex 32）');
  return buf;
}

export function encryptSecret(plain) {
  const key = getKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

export function decryptSecret(payload) {
  if (!payload || typeof payload !== 'string' || payload.split(':').length !== 3) {
    throw new Error('密文格式非法');
  }
  const key = getKey();
  const [iv, tag, data] = payload.split(':');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'hex'));
  decipher.setAuthTag(Buffer.from(tag, 'hex'));
  const dec = Buffer.concat([decipher.update(Buffer.from(data, 'hex')), decipher.final()]);
  return dec.toString('utf8');
}

/** 生成一个合规的主密钥（供首次部署打印提示用） */
export function generateMasterKey() {
  return crypto.randomBytes(32).toString('hex');
}
