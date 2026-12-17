import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { env } from '../../config/env';

export interface EncryptedAudioStorage {
  putChunk(storageKey: string, data: Buffer): Promise<{ storageKey: string; bytesWritten: number }>;
  getChunk(storageKey: string): Promise<Buffer>;
  deleteChunk(storageKey: string): Promise<void>;
}

/**
 * Stores encrypted audio chunks on local server disk under AUDIO_STORAGE_LOCAL_DIR.
 * Audio arrives already encrypted from the device (AES-256-GCM) so the server never holds plaintext audio.
 */
export class LocalEncryptedAudioStorage implements EncryptedAudioStorage {
  constructor(private readonly baseDir: string = env.AUDIO_STORAGE_LOCAL_DIR) {}

  private resolveSafePath(storageKey: string): string {
    const sanitized = storageKey.replace(/\.\./g, '').replace(/^\/+/, '');
    const resolved = path.resolve(this.baseDir, sanitized);
    const root = path.resolve(this.baseDir);
    if (!resolved.startsWith(root + path.sep) && resolved !== root) {
      throw new Error('Invalid storage key path traversal rejected.');
    }
    return resolved;
  }

  async putChunk(storageKey: string, data: Buffer): Promise<{ storageKey: string; bytesWritten: number }> {
    const fullPath = this.resolveSafePath(storageKey);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, data);
    return { storageKey, bytesWritten: data.length };
  }

  async getChunk(storageKey: string): Promise<Buffer> {
    const fullPath = this.resolveSafePath(storageKey);
    return fs.readFile(fullPath);
  }

  async deleteChunk(storageKey: string): Promise<void> {
    const fullPath = this.resolveSafePath(storageKey);
    await fs.rm(fullPath, { force: true }).catch(() => {});
  }
}

export interface S3StorageConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  forcePathStyle: boolean;
}

/**
 * AWS Signature V4 S3-Compatible object storage adapter (works with AWS S3, Cloudflare R2, Backblaze B2, Supabase S3, MinIO).
 * Stores client-encrypted AES-256-GCM audio chunks without external SDK dependencies.
 */
export class S3CompatibleEncryptedAudioStorage implements EncryptedAudioStorage {
  private readonly endpointUrl: URL;

  constructor(private readonly config: S3StorageConfig) {
    if (!config.endpoint || !config.bucket || !config.accessKey || !config.secretKey) {
      throw new Error('S3CompatibleEncryptedAudioStorage requires endpoint, bucket, accessKey, and secretKey.');
    }
    this.endpointUrl = new URL(config.endpoint);
  }

  private buildObjectUrl(storageKey: string): URL {
    const cleanKey = storageKey
      .replace(/\.\./g, '')
      .replace(/^\/+/, '')
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const basePath = this.endpointUrl.pathname.replace(/\/+$/, '');
    if (this.config.forcePathStyle) {
      return new URL(`${this.endpointUrl.origin}${basePath}/${encodeURIComponent(this.config.bucket)}/${cleanKey}`);
    }
    return new URL(`${this.endpointUrl.protocol}//${this.config.bucket}.${this.endpointUrl.host}${basePath}/${cleanKey}`);
  }

  private signHeaders(method: 'PUT' | 'GET' | 'DELETE', targetUrl: URL, body: Buffer, now = new Date()): Record<string, string> {
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = crypto.createHash('sha256').update(body).digest('hex');

    const canonicalHeaders =
      `host:${targetUrl.host}\n` +
      `x-amz-content-sha256:${payloadHash}\n` +
      `x-amz-date:${amzDate}\n`;
    const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

    const canonicalRequest = [
      method,
      targetUrl.pathname,
      targetUrl.searchParams.toString(),
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');

    const scope = `${dateStamp}/${this.config.region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      scope,
      crypto.createHash('sha256').update(canonicalRequest).digest('hex'),
    ].join('\n');

    const kDate = crypto.createHmac('sha256', `AWS4${this.config.secretKey}`).update(dateStamp).digest();
    const kRegion = crypto.createHmac('sha256', kDate).update(this.config.region).digest();
    const kService = crypto.createHmac('sha256', kRegion).update('s3').digest();
    const kSigning = crypto.createHmac('sha256', kService).update('aws4_request').digest();
    const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

    return {
      host: targetUrl.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      Authorization: `AWS4-HMAC-SHA256 Credential=${this.config.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    };
  }

  async putChunk(storageKey: string, data: Buffer): Promise<{ storageKey: string; bytesWritten: number }> {
    const url = this.buildObjectUrl(storageKey);
    const headers = this.signHeaders('PUT', url, data);
    const res = await fetch(url, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/octet-stream', 'Content-Length': String(data.length) },
      body: new Uint8Array(data),
    });
    if (!res.ok) {
      throw new Error(`S3 putChunk failed (${res.status}): ${await res.text().catch(() => res.statusText)}`);
    }
    return { storageKey, bytesWritten: data.length };
  }

  async getChunk(storageKey: string): Promise<Buffer> {
    const url = this.buildObjectUrl(storageKey);
    const headers = this.signHeaders('GET', url, Buffer.alloc(0));
    const res = await fetch(url, { method: 'GET', headers });
    if (!res.ok) {
      throw new Error(`S3 getChunk failed (${res.status}): ${await res.text().catch(() => res.statusText)}`);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  async deleteChunk(storageKey: string): Promise<void> {
    const url = this.buildObjectUrl(storageKey);
    const headers = this.signHeaders('DELETE', url, Buffer.alloc(0));
    const res = await fetch(url, { method: 'DELETE', headers });
    if (!res.ok && res.status !== 404) {
      throw new Error(`S3 deleteChunk failed (${res.status}): ${await res.text().catch(() => res.statusText)}`);
    }
  }
}

export function createAudioStorage(): EncryptedAudioStorage {
  if (env.AUDIO_STORAGE_DRIVER === 'S3_COMPATIBLE') {
    if (!env.S3_ENDPOINT || !env.S3_BUCKET || !env.S3_ACCESS_KEY || !env.S3_SECRET_KEY) {
      throw new Error(
        'AUDIO_STORAGE_DRIVER=S3_COMPATIBLE requires S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, and S3_SECRET_KEY.'
      );
    }
    return new S3CompatibleEncryptedAudioStorage({
      endpoint: env.S3_ENDPOINT,
      region: env.S3_REGION,
      bucket: env.S3_BUCKET,
      accessKey: env.S3_ACCESS_KEY,
      secretKey: env.S3_SECRET_KEY,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
    });
  }
  return new LocalEncryptedAudioStorage(env.AUDIO_STORAGE_LOCAL_DIR);
}
