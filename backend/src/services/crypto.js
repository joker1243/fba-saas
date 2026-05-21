// AES-256-GCM 加密服务 - 用于敏感字段(G+ AppKey/AccessToken)
// 密钥来自环境变量 APP_ENCRYPTION_KEY (32字节 base64)
// 生产环境必须设置 - dev可用 fallback
import crypto from 'node:crypto';

const ALGO = 'aes-256-gcm';
const IV_LEN = 12;  // GCM 推荐 96 位
const TAG_LEN = 16;
const VERSION = 'v1';

// 加载并验证密钥
function loadKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  const isProd = process.env.NODE_ENV === 'production';
  
  // ⭐ 生产强制要求 APP_ENCRYPTION_KEY - 不允许任何回退
  if (isProd && !raw) {
    throw new Error('[CRYPTO] 生产环境 (NODE_ENV=production) 必须显式设置 APP_ENCRYPTION_KEY (32字节 base64) - 不允许从 JWT_SECRET 派生');
  }
  
  if (!raw) {
    // dev 回退: 生成确定性密钥(基于JWT_SECRET) - 仅 dev 用
    const jwtSecret = process.env.JWT_SECRET;
    if (!jwtSecret || jwtSecret.indexOf('CHANGE_ME') >= 0) {
      throw new Error('[CRYPTO] APP_ENCRYPTION_KEY 未设置 - 生产必须设置 32字节 base64 密钥');
    }
    console.warn('[CRYPTO] ⚠ dev 模式 - 用 JWT_SECRET 派生加密密钥 (生产必须显式设置 APP_ENCRYPTION_KEY)');
    return crypto.createHash('sha256').update(jwtSecret).digest();
  }
  // 解码 base64
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new Error(`[CRYPTO] APP_ENCRYPTION_KEY 必须是 32字节 base64 (decoded=${key.length}B) - 生成: openssl rand -base64 32`);
  }
  return key;
}

let cachedKey = null;
function getKey() {
  if (!cachedKey) cachedKey = loadKey();
  return cachedKey;
}

/**
 * 加密文本 → 字符串 (v1:iv_b64:tag_b64:cipher_b64)
 */
export function encrypt(plain) {
  if (plain == null || plain === '') return null;
  const key = getKey();
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const encrypted = Buffer.concat([
    cipher.update(String(plain), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    iv.toString('base64'),
    tag.toString('base64'),
    encrypted.toString('base64'),
  ].join(':');
}

/**
 * 解密 (v1:iv:tag:cipher) → 原文本
 * 解密失败/格式错 抛异常
 */
export function decrypt(enc) {
  if (enc == null || enc === '') return null;
  const parts = String(enc).split(':');
  if (parts.length !== 4) {
    throw new Error('[CRYPTO] 密文格式错误 - 应为 v1:iv:tag:cipher');
  }
  const [version, ivB64, tagB64, cipherB64] = parts;
  if (version !== VERSION) {
    throw new Error(`[CRYPTO] 不支持的版本: ${version}`);
  }
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(cipherB64, 'base64');
  
  const key = getKey();
  const decipher = crypto.createDecipheriv(ALGO, key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]).toString('utf8');
  return plaintext;
}

/**
 * 检测是否已加密 (v1: 前缀)
 */
export function isEncrypted(s) {
  if (!s || typeof s !== 'string') return false;
  return s.startsWith('v1:') && s.split(':').length === 4;
}

/**
 * 安全解密 - 如果是明文(老数据) 直接返回
 */
export function safeDecrypt(s) {
  if (!s) return null;
  if (isEncrypted(s)) {
    try {
      return decrypt(s);
    } catch (e) {
      throw new Error('[CRYPTO] 解密失败 (密钥变更?) ' + e.message);
    }
  }
  // 明文 (兼容老数据 - 应被加密 但不阻止业务)
  return s;
}

/**
 * 健康检查 - 启动时调一次确认密钥可用
 */
export function selfTest() {
  const test = 'hello-world-' + Date.now();
  const enc = encrypt(test);
  const dec = decrypt(enc);
  if (dec !== test) {
    throw new Error('[CRYPTO] 自检失败 加密 ≠ 原文');
  }
  return { ok: true, algorithm: ALGO, keyLength: 32, version: VERSION };
}
